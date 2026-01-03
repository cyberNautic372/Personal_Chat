#!/bin/bash

echo "=== Chat App Server Tests ==="

# Test 1: Check if server is running
echo -n "1. Server status: "
if curl -s -f http://localhost:3000 > /dev/null; then
    echo "✅ Running"
else
    echo "❌ Not running"
    exit 1
fi

# Test 2: Test login endpoint
echo -n "2. Login test: "
LOGIN_RESPONSE=$(curl -s -X POST http://localhost:3000/login \
  -H "Content-Type: application/json" \
  -d '{"username":"user1","password":"pass1"}')
  
if echo "$LOGIN_RESPONSE" | grep -q "token"; then
    echo "✅ Success"
    TOKEN=$(echo "$LOGIN_RESPONSE" | grep -o '"token":"[^"]*"' | cut -d'"' -f4)
else
    echo "❌ Failed"
    exit 1
fi

# Test 3: Test users endpoint
echo -n "3. Users endpoint: "
USERS_RESPONSE=$(curl -s -H "Authorization: Bearer $TOKEN" http://localhost:3000/users)
if echo "$USERS_RESPONSE" | grep -q "username"; then
    USER_COUNT=$(echo "$USERS_RESPONSE" | grep -o '"username"' | wc -l)
    echo "✅ Found $USER_COUNT users"
else
    echo "❌ Failed"
fi

# Test 4: Check Docker containers
echo -n "4. Docker containers: "
if docker ps --format "{{.Names}}" | grep -q "chat-"; then
    echo "✅ Running"
    echo "   Containers: $(docker ps --format "{{.Names}}" | grep "chat-" | tr '\n' ' ')"
else
    echo "❌ Not found"
fi

# Test 5: PostgreSQL connectivity
echo -n "5. PostgreSQL: "
if docker exec chat-db psql -U chat -d chat -c "SELECT 1" > /dev/null 2>&1; then
    echo "✅ Connected"
else
    echo "❌ Failed"
fi

echo "=== Tests Complete ==="
