const express = require('express')
const http = require('http')
const { Server } = require('socket.io')
const jwt = require('jsonwebtoken')
const { Client } = require('pg')
const bcrypt = require('bcrypt')
const { v4: uuid } = require('uuid')
const Memcached = require('memcached')
const amqp = require('amqplib')

const JWT_SECRET = 'supersecret'
const QUEUE = 'chat.messages'
const DELIVERY_QUEUE = 'chat.deliveries'

const app = express()
app.use(express.json())
app.use(express.static('public'))

const server = http.createServer(app)
const io = new Server(server)

let db
let mqChannel
const mc = new Memcached('memcached:11211')

/* ================= DB ================= */
async function connectDB() {
  while (true) {
    try {
      db = new Client({
        host: 'db',
        user: 'chat',
        password: 'chat',
        database: 'chat'
      })
      await db.connect()

      await db.query(`
        CREATE TABLE IF NOT EXISTS users(
          id UUID PRIMARY KEY,
          username TEXT UNIQUE,
          password TEXT,
          last_seen TIMESTAMPTZ
        );
        CREATE TABLE IF NOT EXISTS messages(
          id SERIAL PRIMARY KEY,
          from_id UUID,
          to_id UUID,
          body TEXT,
          status TEXT DEFAULT 'sent',
          ts TIMESTAMPTZ DEFAULT now()
        );
      `)

      const r = await db.query('SELECT COUNT(*) FROM users')
      if (+r.rows[0].count === 0) {
        await db.query(
          'INSERT INTO users(id,username,password) VALUES ($1,$2,$3),($4,$5,$6)',
          [
            uuid(), 'user1', await bcrypt.hash('pass1', 10),
            uuid(), 'user2', await bcrypt.hash('pass2', 10)
          ]
        )
      }

      console.log('✅ DB ready')
      break
    } catch {
      await new Promise(r => setTimeout(r, 2000))
    }
  }
}

/* ================= RABBITMQ ================= */
async function connectRabbit() {
  while (true) {
    try {
      const conn = await amqp.connect('amqp://rabbitmq')
      mqChannel = await conn.createChannel()
      const deliveryConsumer = await conn.createChannel()

      await mqChannel.assertQueue(QUEUE, { durable: true })
      await deliveryConsumer.assertQueue(DELIVERY_QUEUE, { durable: true })

      console.log('✅ RabbitMQ ready')

      // 🔥 ONLY CONSUME DELIVERY EVENTS HERE
      deliveryConsumer.consume(DELIVERY_QUEUE, msg => {
        if (!msg) return

        const data = JSON.parse(msg.content.toString())

        // delivered
        if (data.type === 'delivered') {
          io.to(`user:${data.from}`).emit('message-delivered', {
            tempId: data.tempId,
            realId: data.realId,
            status: 'delivered'
          })

          io.to(`user:${data.to}`).emit('new-message', {
            id: data.realId,
            from_id: data.from,
            to_id: data.to,
            body: data.body,
            status: 'delivered',
            ts: new Date()
          })
        }

        // read
        if (data.type === 'read_confirmed') {
          io.to(`user:${data.from}`).emit('message-read', data.messageId)
        }

        deliveryConsumer.ack(msg)
      })

      break
    } catch {
      await new Promise(r => setTimeout(r, 2000))
    }
  }
}

/* ================= AUTH ================= */
const auth = (req, res, next) => {
  try {
    req.user = jwt.verify(req.headers.authorization.split(' ')[1], JWT_SECRET)
    next()
  } catch {
    res.status(401).end()
  }
}

app.post('/login', async (req, res) => {
  const { username, password } = req.body
  const r = await db.query(
    'SELECT id,password FROM users WHERE username=$1',
    [username]
  )
  if (!r.rows.length) return res.status(401).end()
  if (!await bcrypt.compare(password, r.rows[0].password)) return res.status(401).end()

  res.json({
    token: jwt.sign({ id: r.rows[0].id, username }, JWT_SECRET)
  })
})

/* ================= API ================= */
app.get('/users', auth, async (req, res) => {
  const r = await db.query(
    'SELECT id,username,last_seen FROM users WHERE id<>$1 ORDER BY username',
    [req.user.id]
  )

  const users = await Promise.all(
    r.rows.map(u =>
      new Promise(ok =>
        mc.get(`online:${u.id}`, (_, v) => ok({ ...u, online: !!v }))
      )
    )
  )

  res.json(users)
})

app.get('/messages/:uid', auth, async (req, res) => {
  const r = await db.query(
    `SELECT * FROM messages
     WHERE (from_id=$1 AND to_id=$2)
        OR (from_id=$2 AND to_id=$1)
     ORDER BY ts`,
    [req.user.id, req.params.uid]
  )
  res.json(r.rows)
})

/* ================= SOCKET ================= */
io.on('connection', socket => {
  let me, username

  try {
    const d = jwt.verify(socket.handshake.auth.token, JWT_SECRET)
    me = d.id
    username = d.username
  } catch {
    return socket.disconnect()
  }

  socket.join(`user:${me}`)

  // presence
  mc.set(`online:${me}`, Date.now(), 60)
  io.emit('user-online', { id: me })

  // heartbeat
  const hb = setInterval(() => {
    mc.set(`online:${me}`, Date.now(), 60)
  }, 25000)

  // send message
  socket.on('send', ({ to, body }) => {
    if (!to || !body) return

    const tempId = `tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`

    socket.emit('new-message', {
      id: tempId,
      from_id: me,
      to_id: to,
      body,
      status: 'sent',
      temp: true
    })

    mqChannel.sendToQueue(
      QUEUE,
      Buffer.from(JSON.stringify({
        type: 'message',
        tempId,
        from: me,
        fromUsername: username,
        to,
        body
      })),
      { persistent: true }
    )
  })

  // typing
  socket.on('typing', ({ to }) => {
    io.to(`user:${to}`).emit('user-typing', { from: me, username })
  })

  // 🔥 READ → GOES TO MESSAGE QUEUE (NOT DELIVERY QUEUE)
  socket.on('read', ({ messageId }) => {
    mqChannel.sendToQueue(
      QUEUE,
      Buffer.from(JSON.stringify({
        type: 'read',
        messageId,
        reader: me
      })),
      { persistent: true }
    )
  })

  socket.on('disconnect', async () => {
    clearInterval(hb)
    mc.del(`online:${me}`)
    io.emit('user-offline', { id: me })
    await db.query('UPDATE users SET last_seen=now() WHERE id=$1', [me])
  })
})

/* ================= START ================= */
;(async () => {
  await connectDB()
  await connectRabbit()
  server.listen(3000, () => console.log('🚀 API running on 3000'))
})()
