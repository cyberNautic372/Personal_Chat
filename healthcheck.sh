#!/usr/bin/env bash
set -euo pipefail

echo "🚀 CHAT APP SYSTEM HEALTHCHECK"
echo "================================"

BASE="http://localhost:3000"
TEST_MSG="SYSTEM_TEST_$(date +%s)"

echo
echo "1️⃣ Checking containers"
for c in chat-api chat-worker chat-db chat-memcached chat-rabbitmq; do
  docker ps --format '{{.Names}}' | grep -q "^$c$" \
    || { echo "❌ FAIL: $c not running"; exit 1; }
  echo "✅ $c running"
done

echo
echo "2️⃣ Waiting for API readiness"
curl -s --max-time 3 "$BASE" >/dev/null \
  || { echo "❌ API not responding"; exit 1; }
echo "✅ API responding"

echo
echo "3️⃣ Verifying DB users"
U1=$(docker exec chat-db psql -U chat -d chat -Atc \
"SELECT id FROM users WHERE username='user1';")
U2=$(docker exec chat-db psql -U chat -d chat -Atc \
"SELECT id FROM users WHERE username='user2';")

[[ -z "$U1" || -z "$U2" ]] && { echo "❌ Users missing"; exit 1; }
echo "user1=$U1"
echo "user2=$U2"
echo "✅ Users exist in DB"

echo
echo "4️⃣ JWT authentication"
TOKEN=$(curl -s "$BASE/token/user1" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
[[ -z "$TOKEN" ]] && { echo "❌ JWT failed"; exit 1; }
echo "✅ JWT generated"

echo
echo "5️⃣ Memcached presence (online)"
curl -s -X POST "$BASE/presence/online" \
 -H "Authorization: Bearer $TOKEN" | grep -q ok \
 || { echo "❌ Presence write failed"; exit 1; }
echo "✅ Presence online stored"

echo
echo "6️⃣ Memcached presence (read)"
curl -s "$BASE/presence/$U1" \
 -H "Authorization: Bearer $TOKEN" | grep -q online \
 || { echo "❌ Presence read failed"; exit 1; }
echo "✅ Presence read OK"

echo
echo "7️⃣ Typing indicator (Memcached TTL)"
curl -s -X POST "$BASE/typing/$U2" \
 -H "Authorization: Bearer $TOKEN" | grep -q ok \
 || { echo "❌ Typing indicator failed"; exit 1; }
echo "✅ Typing indicator OK"

echo
echo "8️⃣ Send message via RabbitMQ (UUID SAFE)"
docker exec chat-api node <<JS
const amqp = require("amqplib");
(async()=>{
 const c = await amqp.connect("amqp://rabbitmq");
 const ch = await c.createChannel();
 await ch.assertQueue("messages",{durable:true});
 await ch.sendToQueue(
  "messages",
  Buffer.from(JSON.stringify({
    from:"$U1",
    to:"$U2",
    msg:"$TEST_MSG"
  })),
  {persistent:true}
 );
 await ch.close(); await c.close();
})();
JS
echo "✅ Message queued"

echo
echo "⏳ Waiting for worker to persist"
sleep 3

echo
echo "9️⃣ Verify message persisted (CONTENT-BASED)"
docker exec chat-db psql -U chat -d chat -Atc \
"SELECT body FROM messages ORDER BY ts DESC LIMIT 1;" \
| grep -q "$TEST_MSG" \
|| { echo "❌ Message not persisted"; exit 1; }

echo "✅ Worker persistence OK"

echo
echo "🔟 RabbitMQ queue state"
docker exec chat-rabbitmq rabbitmqctl list_queues name messages_ready messages_unacknowledged

echo
echo "🎉 ALL SYSTEMS WORKING PERFECTLY 🎉"
