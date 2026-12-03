import db from "../db/db.js";
import { notifyWishlistUsers } from "./wishlistController.js";
import {
  CopyError,
  sendError,
  withTransaction,
  assignCopy,
  releaseCopy,
  countAvailable,
  syncStock,
} from "../services/copyService.js";

const TZ = process.env.REPORT_TZ || "Asia/Manila";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// "today" in the configured timezone (en-CA formats as YYYY-MM-DD)
const todayInTz = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: TZ });

export const borrowBook = async (req, res) => {
  const userId = req.user.id;
  const { book_id } = req.body;
  const io = req.app.get("io");

  try {
    const [[book]] = await db.query("SELECT * FROM books WHERE id = ?", [book_id]);
    if (!book) return res.status(404).json({ message: "Book not found" });

    // ✅ CHECK UNPAID FINES FIRST
    const [[{ unpaidFines }]] = await db.query(
      `SELECT COALESCE(SUM(amount), 0) AS unpaidFines
       FROM fines
       WHERE user_id = ? AND status = 'unpaid'`,
      [userId]
    );

    if (unpaidFines > 0) {
      return res.status(400).json({ 
        message: `You have an unpaid fine of ₱${unpaidFines}. Please pay your fine before borrowing.`,
        hasFine: true,
        fineAmount: unpaidFines
      });
    }

    const [[active]] = await db.query(
      `SELECT * FROM borrows 
       WHERE user_id = ? AND book_id = ? AND returned_at IS NULL AND status <> 'rejected'`,
      [userId, book_id]
    );
    if (active) return res.status(400).json({ message: "Book already borrowed" });

    if (book.type === "physical" && book.copies <= 0) {
      return res.status(400).json({ message: "Book out of stock" });
    }

    // ✅ CHANGED FROM 7 TO 3 DAYS
    const dueDate = new Date();
    dueDate.setDate(dueDate.getDate() + 3);

    await db.query(
      `INSERT INTO borrows (user_id, book_id, due_date, status) 
       VALUES (?, ?, ?, 'pending_borrow')`,
      [userId, book_id, dueDate]
    );

    io.to(`user_${userId}`).emit("borrowUpdate", {
      bookId: book_id,
      action: "pending_borrow",
      message: `Borrow request sent for "${book.title}"`,
    });

    io.to("user_admins").emit("borrowUpdate", {
      bookId: book_id,
      userId,
      action: "pending_borrow",
      message: `User ${userId} requested to borrow "${book.title}"`,
    });

    res.json({ message: "Borrow request sent" });

  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Borrow failed" });
  }
};
export const returnBook = async (req, res) => {
  const userId = req.user.id;
  const { book_id } = req.body;
  const io = req.app.get("io");

  try {
    const [[borrow]] = await db.query(
      `SELECT * FROM borrows 
       WHERE user_id = ? AND book_id = ? AND returned_at IS NULL AND status <> 'rejected'`,
      [userId, book_id]
    );

    if (!borrow) {
      return res.status(400).json({ message: "No active borrow found" });
    }

    await db.query(
      `UPDATE borrows 
       SET status = 'pending_return' 
       WHERE id = ?`,
      [borrow.id]
    );

    io.to(`user_${userId}`).emit("borrowUpdate", {
      bookId: book_id,
      action: "pending_return",
      message: `Return request sent`,
    });

    io.to("user_admins").emit("borrowUpdate", {
      bookId: book_id,
      userId,
      action: "pending_return",
      message: `User ${userId} requested return`,
    });

    res.json({ message: "Return request sent" });

  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Return failed" });
  }
};
export const getBorrowHistory = async (req, res) => {
  const userId = req.user.id;
console.log("USER:", req.user);
  try {
    const [rows] = await db.query(
      `SELECT b.*, bk.title, bk.cover_image
       FROM borrows b
       JOIN books bk ON b.book_id = bk.id
       WHERE b.user_id = ?
       ORDER BY b.borrowed_at DESC`,
      [userId]
    );

    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to fetch history" });
  }
};
// borrowController.js

export const getBorrowHistoryByUser = async (req, res) => {
  const { userId } = req.params; // from URL

  try {
    const [rows] = await db.query(
      `SELECT b.*, bk.title, bk.type, bk.cover_image
       FROM borrows b
       JOIN books bk ON b.book_id = bk.id
       WHERE b.user_id = ?
       ORDER BY b.borrowed_at DESC`,
      [userId]
    );

    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to fetch borrow history" });
  }
};
export const adminBorrowBook = async (req, res) => {
  const { user_id, book_id, accession_no } = req.body;
  const io = req.app.get("io");

  try {
    if (!user_id || !book_id) {
      return res.status(400).json({ message: "Missing user or book" });
    }

    const result = await withTransaction(async (conn) => {
      const [[book]] = await conn.query(
        "SELECT * FROM books WHERE id = ? FOR UPDATE",
        [book_id]
      );
      if (!book) throw new CopyError("Book not found", 404);

      const [[active]] = await conn.query(
        `SELECT id FROM borrows
         WHERE user_id = ? AND book_id = ? AND returned_at IS NULL AND status <> 'rejected'`,
        [user_id, book_id]
      );
      if (active) throw new CopyError("Already borrowed");

      // Physical books: take a specific copy (scanned) or the next free one
      let copy = null;
      if (book.type === "physical") {
        copy = await assignCopy(conn, book_id, accession_no);
      }

      const dueDate = new Date();
      dueDate.setDate(dueDate.getDate() + 3);

      await conn.query(
        `INSERT INTO borrows (user_id, book_id, copy_id, due_date, status)
         VALUES (?, ?, ?, ?, 'borrowed')`,
        [user_id, book_id, copy ? copy.id : null, dueDate]
      );

      if (book.type === "physical") await syncStock(conn, book_id);

      return { accession_no: copy ? copy.accession_no : null };
    });

    io.to(`user_${user_id}`).emit("borrowUpdate", {
      bookId: book_id,
      action: "borrowed",
      message: `Book borrowed by admin`
    });

    io.to("user_admins").emit("borrowUpdate", {
      bookId: book_id,
      userId: user_id,
      action: "borrowed",
      message: `Admin borrowed book for user ${user_id}`
    });

    res.json({ message: "Admin borrow success", accession_no: result.accession_no });

  } catch (err) {
    sendError(res, err, "Admin borrow failed");
  }
};

/* ===========================
   GET ACTIVE BORROWS
   - status=returned → returned books only, limited to one day
     (?date=YYYY-MM-DD, defaults to today in REPORT_TZ / Asia/Manila)
   - any other status / no status → unchanged (books still out)
   - each row includes the copy's accession_no / copy_no
=========================== */
export const getActiveBorrows = async (req, res) => {
  const { page = 1, limit = 10, search = "", status = "", date = "" } = req.query;

  const pageNum = Number(page);
  const limitNum = Number(limit);
  const offset = (pageNum - 1) * limitNum;

  try {
    const isReturnedView = status === "returned";
    const day = isReturnedView
      ? (DATE_RE.test(String(date)) ? String(date) : todayInTz())
      : null;

    let where = isReturnedView
      ? "WHERE b.status = 'returned'"
      : "WHERE b.returned_at IS NULL AND b.status <> 'rejected'";
    const params = [];

    if (isReturnedView) {
      // returned_at is set when the return is approved / processed
      where += " AND DATE(b.returned_at) = ?";
      params.push(day);
    } else if (status) {
      where += " AND b.status = ?";
      params.push(status);
    }

    // SEARCH FILTER
    if (search) {
      where += `
        AND (
          u.full_name LIKE ?
          OR u.lrn LIKE ?
          OR bk.title LIKE ?
        )
      `;
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    const orderBy = isReturnedView ? "b.returned_at DESC" : "b.id DESC";

    // MAIN DATA
    const [rows] = await db.query(
      `
      SELECT 
        b.id,
        b.user_id,
        b.book_id,
        b.due_date,
        b.borrowed_at,
        b.returned_at,
        b.status,
        u.full_name,
        u.lrn,
        bk.title,
        bc.accession_no,
        bc.copy_no
      FROM borrows b
      JOIN users u ON u.id = b.user_id
      JOIN books bk ON bk.id = b.book_id
      LEFT JOIN book_copies bc ON bc.id = b.copy_id
      ${where}
      ORDER BY ${orderBy}
      LIMIT ? OFFSET ?
      `,
      [...params, limitNum, offset]
    );

    // COUNT QUERY
    const [[count]] = await db.query(
      `
      SELECT COUNT(*) as total
      FROM borrows b
      JOIN users u ON u.id = b.user_id
      JOIN books bk ON bk.id = b.book_id
      ${where}
      `,
      params
    );

    return res.json({
      borrows: rows,
      page: pageNum,
      totalPages: Math.ceil(count.total / limitNum),
      total: count.total,
      ...(day && { date: day }),
    });

  } catch (err) {
    console.error("ACTIVE BORROWS ERROR:", err);
    res.status(500).json({ message: "Server error" });
  }
};

export const adminReturnBook = async (req, res) => {
  // condition (optional): "available" (default) | "damaged" | "lost"
  const { borrow_id, condition } = req.body;
  const io = req.app.get("io");

  try {
    const result = await withTransaction(async (conn) => {
      // 1. Get borrow record
      const [[borrow]] = await conn.query(
        `SELECT * FROM borrows
         WHERE id = ? AND returned_at IS NULL AND status <> 'rejected' FOR UPDATE`,
        [borrow_id]
      );
      if (!borrow) throw new CopyError("No active borrow found");

      const [[book]] = await conn.query(
        `SELECT id, type, copies, title FROM books WHERE id = ?`,
        [borrow.book_id]
      );
      if (!book) throw new CopyError("Book not found", 404);

      // 2. Mark as returned
      await conn.query(
        `UPDATE borrows SET returned_at = NOW(), status = 'returned' WHERE id = ?`,
        [borrow_id]
      );

      // 3. Put the exact copy back (physical books only)
      let newCopies = book.copies;
      let notify = false;

      if (book.type === "physical") {
        const before = await countAvailable(conn, book.id);

        if (borrow.copy_id) {
          await releaseCopy(conn, borrow.copy_id, condition);
        } else {
          console.warn(`Borrow ${borrow.id} has no copy_id (loan from before the copy migration)`);
        }

        newCopies = await syncStock(conn, book.id);
        notify = before === 0 && newCopies > 0;
      }

      return { borrow, book, newCopies, notify };
    });

    const { borrow, book, newCopies, notify } = result;

    // 4. Wishlist notification trigger (copies went from none to some)
    if (notify) await notifyWishlistUsers(book.id, io);

    // 5. SOCKET EVENTS (ADMIN + USER)
    io.to(`user_${borrow.user_id}`).emit("borrowUpdate", {
      bookId: book.id,
      action: "returned",
      message: `You returned "${book.title}"`
    });

    io.to("user_admins").emit("borrowUpdate", {
      bookId: book.id,
      userId: borrow.user_id,
      action: "returned",
      message: `User ${borrow.user_id} returned "${book.title}"`
    });

    return res.json({
      message: "Book returned successfully",
      newCopies
    });
  } catch (err) {
    sendError(res, err, "Return failed");
  }
};

export const approveBorrow = async (req, res) => {
  // accession_no (optional): approve with a specific scanned copy
  const { borrow_id, accession_no } = req.body;
  const io = req.app.get("io");

  try {
    const result = await withTransaction(async (conn) => {
      const [[borrow]] = await conn.query(
        `SELECT * FROM borrows WHERE id=? AND status='pending_borrow' FOR UPDATE`,
        [borrow_id]
      );
      if (!borrow) throw new CopyError("Invalid request");

      // ✅ CHECK UNPAID FINES
      const [[{ unpaidFines }]] = await conn.query(
        `SELECT COALESCE(SUM(amount), 0) AS unpaidFines
         FROM fines
         WHERE user_id = ? AND status = 'unpaid'`,
        [borrow.user_id]
      );
      if (unpaidFines > 0) {
        throw new CopyError(
          `User has an unpaid fine of ₱${unpaidFines}. Fine must be paid before approving.`,
          400,
          { hasFine: true, fineAmount: unpaidFines }
        );
      }

      const [[book]] = await conn.query(
        `SELECT * FROM books WHERE id=? FOR UPDATE`,
        [borrow.book_id]
      );
      if (!book) throw new CopyError("Book not found", 404);

      let copy = null;
      if (book.type === "physical") {
        copy = await assignCopy(conn, book.id, accession_no);
      }

      await conn.query(
        `UPDATE borrows SET status='borrowed', copy_id=? WHERE id=?`,
        [copy ? copy.id : null, borrow_id]
      );

      if (book.type === "physical") await syncStock(conn, book.id);

      return { borrow, book, accession_no: copy ? copy.accession_no : null };
    });

    io.to(`user_${result.borrow.user_id}`).emit("borrowUpdate", {
      bookId: result.book.id,
      action: "approved",
      message: "Borrow approved"
    });

    res.json({ message: "Borrow approved", accession_no: result.accession_no });

  } catch (err) {
    sendError(res, err, "Error approving borrow");
  }
};

export const approveReturn = async (req, res) => {
  // condition (optional): "available" (default) | "damaged" | "lost"
  const { borrow_id, condition } = req.body;
  const io = req.app.get("io");

  try {
    const result = await withTransaction(async (conn) => {
      const [[borrow]] = await conn.query(
        `SELECT * FROM borrows WHERE id=? AND status='pending_return' FOR UPDATE`,
        [borrow_id]
      );
      if (!borrow) throw new CopyError("Invalid request");

      const [[book]] = await conn.query(
        `SELECT * FROM books WHERE id=?`,
        [borrow.book_id]
      );
      if (!book) throw new CopyError("Book not found", 404);

      await conn.query(
        `UPDATE borrows SET status='returned', returned_at=NOW() WHERE id=?`,
        [borrow_id]
      );

      let notify = false;
      if (book.type === "physical") {
        const before = await countAvailable(conn, book.id);

        if (borrow.copy_id) {
          await releaseCopy(conn, borrow.copy_id, condition);
        } else {
          console.warn(`Borrow ${borrow.id} has no copy_id (loan from before the copy migration)`);
        }

        const after = await syncStock(conn, book.id);
        notify = before === 0 && after > 0;
      }

      return { borrow, book, notify };
    });

    const { borrow, book, notify } = result;

    // ✅ Wishlist notification
    if (notify) await notifyWishlistUsers(book.id, io);

    io.to(`user_${borrow.user_id}`).emit("borrowUpdate", {
      bookId: book.id,
      action: "returned",
      message: "Return approved"
    });

    io.to("user_admins").emit("borrowUpdate", {
      bookId: book.id,
      userId: borrow.user_id,
      action: "returned",
      message: `User ${borrow.user_id} return approved`
    });

    res.json({ message: "Return approved" });

  } catch (err) {
    sendError(res, err, "Error approving return");
  }
};

export const rejectRequest = async (req, res) => {
  const { borrow_id } = req.body;
  const io = req.app.get("io");

  try {
    if (!borrow_id) {
      return res.status(400).json({ message: "Missing borrow id" });
    }

    // Only pending requests can be rejected
    const [[borrow]] = await db.query(
      `SELECT * FROM borrows 
       WHERE id = ? AND status IN ('pending_borrow', 'pending_return')`,
      [borrow_id]
    );

    if (!borrow) {
      return res.status(400).json({ message: "Invalid request" });
    }

    const isBorrowRequest = borrow.status === "pending_borrow";

    if (isBorrowRequest) {
      // Borrow was never approved, so no stock was taken. Mark it rejected.
      await db.query(
        `UPDATE borrows SET status = 'rejected' WHERE id = ?`,
        [borrow_id]
      );
    } else {
      // Return was denied, so the student still has the book.
      await db.query(
        `UPDATE borrows SET status = 'borrowed' WHERE id = ?`,
        [borrow_id]
      );
    }

    const message = isBorrowRequest
      ? "Borrow request rejected"
      : "Return request rejected";

    io.to(`user_${borrow.user_id}`).emit("borrowUpdate", {
      bookId: borrow.book_id,
      action: "rejected",
      message,
    });

    io.to("user_admins").emit("borrowUpdate", {
      bookId: borrow.book_id,
      userId: borrow.user_id,
      action: "rejected",
      message: `${message} for user ${borrow.user_id}`,
    });

    res.json({ message });

  } catch (err) {
    console.error("REJECT ERROR:", err);
    res.status(500).json({ message: "Error rejecting request" });
  }
};