// services/copyService.js
// Per-copy tracking: every physical copy of a book is a row in book_copies
// with its own accession number (LIB-000041). books.copies stays as a cached
// "available right now" count, kept in sync by syncStock(), so everything that
// already reads books.copies (dashboard, chatbot, reports...) keeps working.

import db from "../db/db.js";

export class CopyError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

// Send a CopyError as a normal API error, or fall back to a 500.
export const sendError = (res, err, fallbackMessage) => {
  if (err instanceof CopyError) {
    return res.status(err.status).json({ message: err.message, ...err.extra });
  }
  console.error(fallbackMessage, err);
  return res.status(500).json({ message: fallbackMessage });
};

export const formatAccession = (id) => `LIB-${String(id).padStart(6, "0")}`;

// Run fn(conn) inside a transaction.
export async function withTransaction(fn) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch { /* ignore */ }
    throw err;
  } finally {
    conn.release();
  }
}

// Create `count` new copies of a book. Returns the new rows.
export async function createCopies(conn, bookId, count) {
  const n = Number(count) || 0;
  if (n <= 0) return [];

  const [[{ maxNo }]] = await conn.query(
    "SELECT COALESCE(MAX(copy_no), 0) AS maxNo FROM book_copies WHERE book_id = ?",
    [bookId]
  );

  const created = [];
  for (let i = 1; i <= n; i++) {
    const copyNo = Number(maxNo) + i;
    const [ins] = await conn.query(
      "INSERT INTO book_copies (book_id, copy_no, status) VALUES (?, ?, 'available')",
      [bookId, copyNo]
    );
    const accession = formatAccession(ins.insertId);
    await conn.query("UPDATE book_copies SET accession_no = ? WHERE id = ?", [
      accession,
      ins.insertId,
    ]);
    created.push({ id: ins.insertId, book_id: bookId, copy_no: copyNo, accession_no: accession });
  }
  return created;
}

export async function countAvailable(conn, bookId) {
  const [[{ n }]] = await conn.query(
    "SELECT COUNT(*) AS n FROM book_copies WHERE book_id = ? AND status = 'available'",
    [bookId]
  );
  return Number(n);
}

// Make books.copies / books.status match the real number of available copies.
export async function syncStock(conn, bookId) {
  const n = await countAvailable(conn, bookId);
  await conn.query(
    "UPDATE books SET copies = ?, status = ? WHERE id = ? AND type <> 'digital'",
    [n, n > 0 ? "available" : "unavailable", bookId]
  );
  return n;
}

// Pick a copy for a loan and mark it borrowed.
// accessionNo given  -> that exact copy (must belong to the book and be available)
// accessionNo absent -> the lowest-numbered available copy
export async function assignCopy(conn, bookId, accessionNo = null) {
  let copy;

  if (accessionNo) {
    const [[row]] = await conn.query(
      "SELECT * FROM book_copies WHERE accession_no = ? FOR UPDATE",
      [String(accessionNo).trim()]
    );
    if (!row) throw new CopyError(`Copy ${accessionNo} not found`, 404);
    if (Number(row.book_id) !== Number(bookId)) {
      throw new CopyError(`Copy ${accessionNo} belongs to a different book`);
    }
    if (row.status !== "available") {
      throw new CopyError(`Copy ${accessionNo} is not available (${row.status})`);
    }
    copy = row;
  } else {
    const [[row]] = await conn.query(
      `SELECT * FROM book_copies
       WHERE book_id = ? AND status = 'available'
       ORDER BY copy_no ASC LIMIT 1 FOR UPDATE`,
      [bookId]
    );
    if (!row) throw new CopyError("Out of stock");
    copy = row;
  }

  await conn.query("UPDATE book_copies SET status = 'borrowed' WHERE id = ?", [copy.id]);
  return copy;
}

// Put a copy back after a return. condition: available | damaged | lost
export async function releaseCopy(conn, copyId, condition = "available") {
  const status = ["damaged", "lost"].includes(condition) ? condition : "available";
  await conn.query("UPDATE book_copies SET status = ? WHERE id = ?", [status, copyId]);
  return status;
}
