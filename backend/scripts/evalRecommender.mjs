import db from "../db/db.js";

const ML = process.env.ML_SERVICE_URL;
const K = 3;

if (!ML) {
  console.error("ML_SERVICE_URL is not set");
  process.exit(1);
}

const [users] = await db.query(`
  SELECT user_id FROM borrows
  GROUP BY user_id
  HAVING COUNT(DISTINCT book_id) >= 2
`);

let evaluated = 0;
let skipped = 0;
let hits = 0;

for (const { user_id } of users) {
  // Most recent borrow is the held-out item
  const [[last]] = await db.query(
    `SELECT book_id FROM borrows
     WHERE user_id = ?
     ORDER BY borrowed_at DESC, id DESC
     LIMIT 1`,
    [user_id]
  );

  try {
    const res = await fetch(`${ML}/recommend/${user_id}?top_n=${K}`, {
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const data = await res.json();
    const topK = (data.recommendations || []).slice(0, K).map((r) => Number(r.id));

    if (topK.includes(Number(last.book_id))) hits++;
    evaluated++;
  } catch (err) {
    skipped++;
    console.warn(`skip user ${user_id}: ${err.message}`);
  }
}

const eligible = users.length;
const precisionAt3 = evaluated ? (hits / evaluated) / K : 0;
const recallAt3 = evaluated ? hits / evaluated : 0;

console.log("\n=== Offline Evaluation (K = 3) ===");
console.log(`Eligible students: ${eligible}`);
console.log(`Evaluated:         ${evaluated}`);
console.log(`Skipped (errors):  ${skipped}`);
console.log(`Hits:              ${hits}`);
console.log(`Precision@3:       ${precisionAt3.toFixed(3)}`);
console.log(`Recall@3:          ${recallAt3.toFixed(3)}`);
process.exit(0);