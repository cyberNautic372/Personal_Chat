const API = location.origin
let token = null
let socket = null
let currentUser = null
let myUserId = null
let myUsername = null
let typingTimeout = null
let pendingMessages = new Map()
let onlineUsers = new Set() // Track online users locally

async function login() {
  const username = document.getElementById('username').value.trim()
  const password = document.getElementById('password').value.trim()

  if (!username || !password) {
    alert('Please enter username and password')
    return
  }

  try {
    const response = await fetch(API + '/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    })

    if (!response.ok) {
      alert('Login failed - check credentials')
      return
    }

    const data = await response.json()
    token = data.token

    const payload = JSON.parse(atob(token.split('.')[1]))
    myUserId = payload.id
    myUsername = payload.username

    localStorage.setItem('chat_token', token)
    localStorage.setItem('chat_user', JSON.stringify({
      id: myUserId,
      username: myUsername
    }))

    startChat()
  } catch (err) {
    console.error('Login error:', err)
    alert('Login error - check console')
  }
}

function startChat() {
  document.getElementById('loginBox').style.display = 'none'
  document.getElementById('chatBox').style.display = 'block'

  initializeSocket()
  loadUsers()
}

function initializeSocket() {
  socket = io(API, {
    auth: { token },
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    timeout: 20000
  })

  socket.on('connect', () => {
    console.log('Connected to chat server')
    enableChatInput()
    loadUsers()
  })

  socket.on('disconnect', () => {
    console.log('Disconnected from chat server')
    disableChatInput()
  })

  socket.on('connect_error', (err) => {
    console.error('Connection error:', err)
  })

  // 🔧 FIX 5: Client tracks online users locally
  socket.on('user-online', (user) => {
    if (user.id !== myUserId) {
      onlineUsers.add(user.id)
      updateUserStatus(user.id, true)
    }
  })

  socket.on('user-offline', (user) => {
    onlineUsers.delete(user.id)
    updateUserStatus(user.id, false)
  })

  socket.on('new-message', (message) => {
    handleNewMessage(message)
  })

  socket.on('message-delivered', (data) => {
    handleMessageDelivery(data)
  })

  socket.on('message-read', (messageId) => {
    updateMessageStatus(messageId, 'read')
  })

  socket.on('user-typing', (data) => {
    showTypingIndicator(data)
  })
}

function enableChatInput() {
  document.getElementById('msg').disabled = false
  document.querySelector('button[onclick="send()"]').disabled = false
}

function disableChatInput() {
  document.getElementById('msg').disabled = true
  document.querySelector('button[onclick="send()"]').disabled = true
}

async function loadUsers() {
  const usersList = document.getElementById('users')

  try {
    const response = await fetch(API + '/users', {
      headers: { 'Authorization': 'Bearer ' + token }
    })

    if (!response.ok) throw new Error('Failed to load users')

    const users = await response.json()

    if (users.length === 0) {
      usersList.innerHTML = '<li class="list-group-item bg-dark text-light">No other users found</li>'
      return
    }

    usersList.innerHTML = ''

    users.forEach(user => {
      // 🔧 FIX 5: Use local online tracking
      const isOnline = onlineUsers.has(user.id) || user.online
      
      const li = document.createElement('li')
      li.className = 'list-group-item bg-dark text-light user-list-item d-flex justify-content-between align-items-center'
      li.innerHTML = `
        <div>
          <strong>${user.username}</strong>
          ${isOnline ?
            '<span class="user-online ms-2">● Online</span>' :
            '<span class="user-offline ms-2">● Offline</span>'
          }
        </div>
        <span class="badge ${isOnline ? 'bg-success' : 'bg-secondary'}">
          ${isOnline ? '🟢' : '⚫'}
        </span>
      `
      li.onclick = () => openChat(user)
      usersList.appendChild(li)
    })
  } catch (err) {
    console.error('Error loading users:', err)
    usersList.innerHTML = '<li class="list-group-item bg-dark text-danger">Error loading users</li>'
  }
}

function updateUserStatus(userId, isOnline) {
  if (isOnline) {
    onlineUsers.add(userId)
  } else {
    onlineUsers.delete(userId)
  }
  
  // Update UI
  const users = document.querySelectorAll('#users li')
  users.forEach(li => {
    const usernameSpan = li.querySelector('strong')
    if (usernameSpan && currentUser && usernameSpan.textContent === currentUser.username) {
      const badge = li.querySelector('.badge')
      const statusSpan = li.querySelector('.user-online, .user-offline')

      if (badge) {
        badge.className = isOnline ? 'badge bg-success' : 'badge bg-secondary'
        badge.textContent = isOnline ? '🟢' : '⚫'
      }

      if (statusSpan) {
        statusSpan.className = isOnline ? 'user-online ms-2' : 'user-offline ms-2'
        statusSpan.textContent = isOnline ? '● Online' : '● Offline'
      }

      const userStatus = document.getElementById('userStatus')
      if (userStatus) {
        userStatus.textContent = isOnline ? '🟢 Online' : '⚫ Offline'
        userStatus.className = isOnline ? 'small text-success' : 'small text-muted'
      }
    }
  })
}

async function openChat(user) {
  currentUser = user
  const messagesContainer = document.getElementById('messages')
  const chatHeader = document.getElementById('currentChatUser')
  const userStatus = document.getElementById('userStatus')
  const msgInput = document.getElementById('msg')

  chatHeader.textContent = user.username
  const isOnline = onlineUsers.has(user.id)
  userStatus.textContent = isOnline ? '🟢 Online' : '⚫ Offline'
  userStatus.className = isOnline ? 'small text-success' : 'small text-muted'

  msgInput.disabled = false
  msgInput.placeholder = `Message ${user.username}...`
  msgInput.focus()

  document.getElementById('typingIndicator').textContent = ''

  messagesContainer.innerHTML = '<div class="text-center text-muted">Loading messages...</div>'

  try {
    const response = await fetch(API + '/messages/' + user.id, {
      headers: { 'Authorization': 'Bearer ' + token }
    })

    if (!response.ok) throw new Error('Failed to load messages')

    const messages = await response.json()
    messagesContainer.innerHTML = ''

    if (messages.length === 0) {
      messagesContainer.innerHTML = '<div class="text-center text-muted">No messages yet. Start the conversation!</div>'
      return
    }

    messages.forEach(message => {
      displayMessage(message)
    })

    messagesContainer.scrollTop = messagesContainer.scrollHeight

    // Mark received messages as read
    messages.forEach(message => {
      if (message.to_id === myUserId && message.status !== 'read') {
        // 🔧 FIX 4: Send object, not just ID
        socket.emit('read', { messageId: message.id })
      }
    })
  } catch (err) {
    console.error('Error loading messages:', err)
    messagesContainer.innerHTML = '<div class="text-center text-danger">Error loading messages</div>'
  }
}

function displayMessage(message) {
  if (!currentUser) return

  const isForCurrentChat =
    (message.from_id === currentUser.id && message.to_id === myUserId) ||
    (message.to_id === currentUser.id && message.from_id === myUserId)

  if (!isForCurrentChat) return

  const messagesContainer = document.getElementById('messages')

  // Remove duplicate temp message
  const tempMsgDiv = document.getElementById('msg-' + (message.tempId || message.id))
  if (tempMsgDiv) {
    tempMsgDiv.remove()
  }

  const messageDiv = document.createElement('div')

  const isSentByMe = message.from_id === myUserId

  messageDiv.className = isSentByMe ? 'message-sent' : 'message-received'
  messageDiv.id = 'msg-' + message.id

  const time = message.ts ? new Date(message.ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit'
  }) : 'Just now'

  let statusText = ''
  let statusClass = 'status-sent'

  if (isSentByMe) {
    if (message.status === 'sent') {
      statusText = '✓ Sent'
      statusClass = 'status-sent'
    } else if (message.status === 'delivered') {
      statusText = '✓✓ Delivered'
      statusClass = 'status-delivered'
    } else if (message.status === 'read') {
      statusText = '✓✓ Read'
      statusClass = 'status-read'
    }
  }

  messageDiv.innerHTML = `
    <div>${message.body}</div>
    <div class="message-time">${time}</div>
    ${isSentByMe ? `<div class="message-status ${statusClass}">${statusText}</div>` : ''}
  `

  messagesContainer.appendChild(messageDiv)
  messagesContainer.scrollTop = messagesContainer.scrollHeight
}

function handleNewMessage(message) {
  if (!currentUser) {
    loadUsers()
    return
  }

  if (message.temp && message.from_id === myUserId) {
    pendingMessages.set(message.id, message)
  }

  const isForCurrentChat =
    (message.from_id === currentUser.id && message.to_id === myUserId) ||
    (message.to_id === currentUser.id && message.from_id === myUserId)

  if (isForCurrentChat) {
    displayMessage(message)

    if (message.to_id === myUserId && message.status !== 'read' && !message.temp) {
      socket.emit('read', { messageId: message.id })
    }
  } else {
    loadUsers()
  }
}

function handleMessageDelivery(data) {
  const pendingMsg = pendingMessages.get(data.tempId)
  if (pendingMsg) {
    const tempDiv = document.getElementById('msg-' + data.tempId)
    if (tempDiv) {
      tempDiv.id = 'msg-' + data.realId

      const statusDiv = tempDiv.querySelector('.message-status')
      if (statusDiv) {
        statusDiv.textContent = data.status === 'delivered' ? '✓✓ Delivered' : '✓✓ Read'
        statusDiv.className = `message-status status-${data.status}`
      }
    }

    pendingMessages.delete(data.tempId)
  }
}

function updateMessageStatus(messageId, status) {
  const messageDiv = document.getElementById('msg-' + messageId)
  if (!messageDiv) return

  const statusDiv = messageDiv.querySelector('.message-status')
  if (statusDiv) {
    let statusText = ''
    let statusClass = 'status-sent'

    if (status === 'delivered') {
      statusText = '✓✓ Delivered'
      statusClass = 'status-delivered'
    } else if (status === 'read') {
      statusText = '✓✓ Read'
      statusClass = 'status-read'
    }

    statusDiv.className = `message-status ${statusClass}`
    statusDiv.textContent = statusText
  }
}

function send() {
  if (!currentUser) {
    alert('Please select a user to chat with')
    return
  }

  const msgInput = document.getElementById('msg')
  const message = msgInput.value.trim()

  if (!message) return

  socket.emit('send', {
    to: currentUser.id,
    body: message
  })

  msgInput.value = ''
  msgInput.focus()
}

document.getElementById('msg').addEventListener('input', function() {
  if (!currentUser) return

  if (typingTimeout) clearTimeout(typingTimeout)

  socket.emit('typing', { to: currentUser.id })

  typingTimeout = setTimeout(() => {
    // Typing stopped
  }, 1000)
})

document.getElementById('msg').addEventListener('keypress', function(e) {
  if (e.key === 'Enter') {
    send()
  }
})

function showTypingIndicator(data) {
  if (!currentUser || currentUser.id !== data.from) return

  const typingIndicator = document.getElementById('typingIndicator')
  typingIndicator.textContent = `${data.username} is typing...`

  setTimeout(() => {
    typingIndicator.textContent = ''
  }, 1500)
}

window.addEventListener('load', () => {
  const savedToken = localStorage.getItem('chat_token')
  const savedUser = localStorage.getItem('chat_user')

  if (savedToken && savedUser) {
    try {
      token = savedToken
      const userData = JSON.parse(savedUser)
      myUserId = userData.id
      myUsername = userData.username
      startChat()
    } catch (err) {
      console.error('Error restoring session:', err)
      localStorage.clear()
    }
  }
})
