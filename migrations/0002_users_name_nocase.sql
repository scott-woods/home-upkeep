-- "Sam" and "sam" must be the same person. The original UNIQUE is case-sensitive,
-- so enforce case-insensitive uniqueness as well.
CREATE UNIQUE INDEX idx_users_name_nocase ON users(name COLLATE NOCASE);
