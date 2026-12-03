-- Per-copy tracking. Run ONLY if `node scripts/migrateCopies.js` fails with a
-- permission error (the app user may not be allowed to create tables).
-- Run once as the MySQL admin:  sudo mysql library_db < backend/migrations/001_book_copies.sql
-- Then run `node scripts/migrateCopies.js` to back-fill the existing books.
--
-- If books.id is not a plain INT (e.g. INT UNSIGNED), change book_id below to match.

CREATE TABLE IF NOT EXISTS book_copies (
  id           INT AUTO_INCREMENT PRIMARY KEY,
  book_id      INT NOT NULL,
  copy_no      INT NOT NULL,
  accession_no VARCHAR(20) NULL,
  status       ENUM('available','borrowed','lost','damaged') NOT NULL DEFAULT 'available',
  created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_accession (accession_no),
  UNIQUE KEY uq_book_copy (book_id, copy_no),
  KEY idx_book_status (book_id, status)
) ENGINE=InnoDB;

-- Run this line only once (it errors if the column already exists):
ALTER TABLE borrows ADD COLUMN copy_id INT NULL, ADD KEY idx_borrows_copy (copy_id);
