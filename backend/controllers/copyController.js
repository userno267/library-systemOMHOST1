// controllers/copyController.js
import db from "../db/db.js";
import { CopyError, sendError, syncStock, withTransaction } from "../services/copyService.js";
import { notifyWishlistUsers } from "./wishlistController.js";

/* List every copy of a book, with the current borrower (admin) */
export const getCopiesByBook = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT c.id, c.accession_no, c.copy_no, c.status, c.created_at,
              b.id AS borrow_id, b.due_date, b.status AS borrow_status,
              u.full_name AS borrower, u.lrn AS borrower_lrn
       FROM book_copies c
       LEFT JOIN borrows b
         ON b.copy_id = c.id AND b.returned_at IS NULL AND b.status <> 'rejected'
       LEFT JOIN users u ON u.id = b.user_id
       WHERE c.book_id = ?
       ORDER BY c.copy_no ASC`,
      [req.params.bookId]
    );
    res.json({ copies: rows });
  } catch (err) {
    sendError(res, err, "Failed to load copies");
  }
};

/* Resolve a scanned accession number (COPY:LIB-000041) to its book */
export const lookupCopy = async (req, res) => {
  try {
    const code = String(req.params.code || "").trim();
    const [[copy]] = await db.query(
      `SELECT id, book_id, accession_no, copy_no, status
       FROM book_copies WHERE accession_no = ?`,
      [code]
    );
    if (!copy) return res.status(404).json({ message: `Copy ${code} not found` });
    res.json(copy);
  } catch (err) {
    sendError(res, err, "Lookup failed");
  }
};

/* Mark a copy available / damaged / lost (admin). Borrowed copies must be returned first. */
export const updateCopyStatus = async (req, res) => {
  const { status } = req.body;
  try {
    if (!["available", "damaged", "lost"].includes(status)) {
      return res.status(400).json({ message: "Status must be available, damaged or lost" });
    }

    const result = await withTransaction(async (conn) => {
      const [[copy]] = await conn.query(
        "SELECT * FROM book_copies WHERE id = ? FOR UPDATE",
        [req.params.id]
      );
      if (!copy) throw new CopyError("Copy not found", 404);
      if (copy.status === "borrowed") {
        throw new CopyError("This copy is currently borrowed. Process the return first.");
      }

      const [[{ cnt }]] = await conn.query(
        "SELECT COUNT(*) AS cnt FROM book_copies WHERE book_id = ? AND status = 'available'",
        [copy.book_id]
      );

      await conn.query("UPDATE book_copies SET status = ? WHERE id = ?", [status, copy.id]);
      const after = await syncStock(conn, copy.book_id);

      return { bookId: copy.book_id, notify: Number(cnt) === 0 && after > 0, available: after };
    });

    if (result.notify) await notifyWishlistUsers(result.bookId, req.app.get("io"));
    req.app.get("io")?.emit("booksUpdated");

    res.json({ success: true, available: result.available });
  } catch (err) {
    sendError(res, err, "Failed to update copy");
  }
};
