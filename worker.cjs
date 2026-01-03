const amqp = require('amqplib')
const { Client } = require('pg')

let db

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
      console.log('✅ Worker DB connected')
      break
    } catch {
      console.log('⏳ Worker waiting for DB...')
      await new Promise(r => setTimeout(r, 2000))
    }
  }
}

async function connectRabbit() {
  while (true) {
    try {
      const conn = await amqp.connect('amqp://rabbitmq')
      const mqChannel = await conn.createChannel()
      const deliveryChannel = await conn.createChannel()
      
      await mqChannel.assertQueue('chat.messages', { durable: true })
      await deliveryChannel.assertQueue('chat.deliveries', { durable: true })

      console.log('✅ Worker RabbitMQ connected')

      // Consume messages from API server
      mqChannel.consume('chat.messages', async (msg) => {
        if (!msg) return

        try {
          const { tempId, from, fromUsername, to, body } = JSON.parse(msg.content.toString())

          // Insert message
          const r = await db.query(
            `INSERT INTO messages(from_id, to_id, body, status)
             VALUES ($1, $2, $3, 'sent') RETURNING *`,
            [from, to, body]
          )

          const realId = r.rows[0].id

          // Update to delivered
          await db.query(
            `UPDATE messages SET status='delivered' WHERE id=$1`,
            [realId]
          )

          // ✅ FIX: Publish to deliveries queue (NOT Socket.IO)
          deliveryChannel.sendToQueue(
            'chat.deliveries',
            Buffer.from(JSON.stringify({
              type: 'delivered',
              tempId: tempId,
              realId: realId,
              from: from,
              to: to,
              body: body
            })),
            { persistent: true }
          )

          mqChannel.ack(msg)
        } catch (err) {
          console.error('Error processing message:', err)
          mqChannel.nack(msg)
        }
      })

      // Consume read receipts
      deliveryChannel.consume('chat.deliveries', async (msg) => {
        if (!msg) return

        try {
          const data = JSON.parse(msg.content.toString())
          
          if (data.type === 'read') {
            // ✅ FIX: Use realId from message, don't guess
            let realId = data.realId || data.messageId
            
            // Only if it's still a temp ID, try to find it
            if (realId.startsWith('tmp-')) {
              const r = await db.query(
                `SELECT id FROM messages 
                 WHERE from_id=$1 AND to_id=$2 AND body=$3
                 ORDER BY ts DESC LIMIT 1`,
                [data.reader, data.from || data.sender, data.body || '']
              )
              if (r.rows.length > 0) {
                realId = r.rows[0].id
              } else {
                console.warn('Could not resolve temp ID:', realId)
                deliveryChannel.ack(msg)
                return
              }
            }

            // Update read status
            await db.query(
              `UPDATE messages SET status='read' WHERE id=$1`,
              [realId]
            )

            // ✅ FIX: Publish read confirmation back
            deliveryChannel.sendToQueue(
              'chat.deliveries',
              Buffer.from(JSON.stringify({
                type: 'read_confirmed',
                messageId: realId
              })),
              { persistent: true }
            )
          }
          
          deliveryChannel.ack(msg)
        } catch (err) {
          console.error('Error processing read receipt:', err)
          deliveryChannel.nack(msg)
        }
      })

      break
    } catch {
      console.log('⏳ Worker waiting for RabbitMQ...')
      await new Promise(r => setTimeout(r, 2000))
    }
  }
}

async function start() {
  await connectDB()
  await connectRabbit()
  console.log('🎯 Worker ready to process messages')
}

start()
