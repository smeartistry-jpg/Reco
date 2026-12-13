-- PostGIS: geography types and distance queries for matching Technicians to Sites.
CREATE EXTENSION IF NOT EXISTS postgis;
--> statement-breakpoint
-- pgcrypto: digest() and hmac() for hashing one-time codes and tokens before they are stored.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
