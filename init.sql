CREATE TABLE users (
  id UUID PRIMARY KEY,
  created_at TIMESTAMP DEFAULT now()
);

CREATE TABLE qr_sessions (
  token UUID PRIMARY KEY,
  user_id UUID,
  expires_at TIMESTAMP
);
