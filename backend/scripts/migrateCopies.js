// scripts/migrateCopies.js
// One-time migration to per-copy tracking.
//   node scripts/migrateCopies.js --dry   -> show what would happen, change nothing
//   node scripts/migrateCopies.js         -> create tables/columns and back-fill
// Safe to run more than once: books that already have copy rows are skipped.

import db from "../db/db.js";
import { createCopies, syncStock } from "../services/copyService.js";

const DRY = process.argv.includes("--dry");
const log = (...a) => console.log(...a);

async function columnExists(table, column) {
  const [[r]] = await db.query(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return Number(r.n) > 0;
}

async function tableExists(table) {
  const [[r]] = await db.query(
    `SELECT COUNT(*) AS n FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table]
  );
  return Number(r.n) > 0;
}

async function ensureSchema() {
  if (!(await tableExists("book_copies"))) {
    const [[col]] = await db.query(
      `SELECT COLUMN_TYPE AS t FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'books' AND COLUMN_NAME = 'id'`
    );
    const idType = col?.t || "int";
    log(`Creating table book_copies (book_id type: ${idType})...`);
    await db.query(`
      CREATE TABLE book_copies (
        id           INT AUTO_INCREMENT PRIMARY KEY,
        book_id      ${idType} NOT NULL,
        copy_no      INT NOT NULL,
        accession_no VARCHAR(20) NULL,
        status       ENUM('available','borrowed','lost','damaged') NOT NULL DEFAULT 'available',
        created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_accession (accession_no),
        UNIQUE KEY uq_book_copy (book_id, copy_no),
        KEY idx_book_status (book_id, status)
      ) ENGINE=InnoDB
    `);
    try {
      await db.query(
        `ALTER TABLE book_copies
         ADD CONSTRAINT fk_book_copies_book
         FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE`
      );
      log("  foreign key added");
    } catch (e) {
      log(`  (foreign key skipped: ${e.message}) - deleting books still removes their copies in code`);
    }
  } else {
    log("book_copies already exists");
  }

  if (!(await columnExists("borrows", "copy_id"))) {
    log("Adding borrows.copy_id...");
    await db.query("ALTER TABLE borrows ADD COLUMN copy_id INT NULL, ADD KEY idx_borrows_copy (copy_id)");
  } else {
    log("borrows.copy_id already exists");
  }
}

async function backfill() {
  const [books] = await db.query(
    "SELECT id, title, copies FROM books WHERE type <> 'digital' ORDER BY id"
  );

  let booksDone = 0, copiesMade = 0, linked = 0, skipped = 0;
  const mismatches = [];
  const hasTable = await tableExists("book_copies");

  for (const book of books) {
    if (hasTable) {
      const [[{ n }]] = await db.query(
        "SELECT COUNT(*) AS n FROM book_copies WHERE book_id = ?", [book.id]
      );
      if (Number(n) > 0) { skipped++; continue; }
    }

    // Copies currently out. Stock was already taken for these.
    const [open] = await db.query(
      `SELECT id FROM borrows
       WHERE book_id = ? AND returned_at IS NULL
         AND status IN ('borrowed','overdue','pending_return')
       ORDER BY id`,
      [book.id]
    );

    const onShelf = Math.max(0, Number(book.copies) || 0);
    const total = onShelf + open.length;
    if (total === 0) continue;

    if (DRY) {
      log(`  [dry] book ${book.id} "${book.title}": ${total} copies (${open.length} out, ${onShelf} on shelf)`);
      booksDone++; copiesMade += total; linked += open.length;
      continue;
    }

    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const copies = await createCopies(conn, book.id, total);
      for (let i = 0; i < open.length; i++) {
        await conn.query("UPDATE book_copies SET status='borrowed' WHERE id=?", [copies[i].id]);
        await conn.query("UPDATE borrows SET copy_id=? WHERE id=?", [copies[i].id, open[i].id]);
      }
      const available = await syncStock(conn, book.id);
      await conn.commit();

      booksDone++; copiesMade += total; linked += open.length;
      if (available !== onShelf) mismatches.push({ id: book.id, title: book.title, before: onShelf, after: available });
    } catch (e) {
      await conn.rollback();
      console.error(`  FAILED book ${book.id}: ${e.message}`);
    } finally {
      conn.release();
    }
  }

  log(`\n${DRY ? "[DRY RUN] would process" : "Processed"} ${booksDone} book(s): ${copiesMade} copies, ${linked} open loans linked. Skipped (already migrated): ${skipped}.`);
  if (mismatches.length) {
    log("Stock count changed for these books (check them):");
    console.table(mismatches);
  }
}

try {
  if (DRY) log("DRY RUN - no changes will be made\n");
  else await ensureSchema();
  await backfill();
} catch (e) {
  console.error("\nMigration failed:", e.message);
  if (/denied|privilege|command denied/i.test(e.message)) {
    console.error("The app database user cannot create tables. Run backend/migrations/001_book_copies.sql as the MySQL admin, then run this script again.");
  }
  process.exitCode = 1;
} finally {
  await db.end();
}
