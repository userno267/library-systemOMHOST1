import cron from "node-cron";
import db from "../db/db.js";

const TZ = process.env.REPORT_TZ || "Asia/Manila";

// "today" in the configured timezone (en-CA formats as YYYY-MM-DD)
const todayInTz = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: TZ });

// Close open attendance records from earlier days.
// time_out stays NULL (the real exit time is unknown), but auto_closed = 1
// marks the record as finished so it no longer shows as "Inside".
export const closeStaleAttendance = async (io) => {
  const today = todayInTz();

  const [result] = await db.query(
    `UPDATE attendance
     SET auto_closed = 1
     WHERE time_out IS NULL
       AND auto_closed = 0
       AND date < ?`,
    [today]
  );

  console.log(
    `🕛 Attendance auto-close: ${result.affectedRows} record(s) closed (dates before ${today})`
  );

  if (result.affectedRows > 0) {
    io?.to("user_admins").emit("attendanceUpdate", {
      action: "auto_closed",
      count: result.affectedRows,
      date: today,
    });
  }

  return result.affectedRows;
};

// Runs at 00:05 Manila time every day
export const startAttendanceCron = (io) => {
  cron.schedule(
    "5 0 * * *",
    async () => {
      try {
        await closeStaleAttendance(io);
      } catch (err) {
        console.error("❌ Attendance cron error:", err);
      }
    },
    { timezone: TZ }
  );
};