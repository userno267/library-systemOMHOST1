import express from "express";
import { auth } from "../middleware/auth.js";
import { adminOnly } from "../middleware/admin.js";
import {
  getCopiesByBook,
  lookupCopy,
  updateCopyStatus,
} from "../controllers/copyController.js";

const router = express.Router();

router.get("/lookup/:code", auth, lookupCopy);
router.get("/book/:bookId", auth, adminOnly, getCopiesByBook);
router.patch("/:id/status", auth, adminOnly, updateCopyStatus);

export default router;
