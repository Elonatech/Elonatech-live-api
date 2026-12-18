const Job = require("../model/jobModel");
const Application = require("../model/jobApplicationModel");
const Blog = require("../model/blogModel");
const logger = require("../lib/logger");

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const models = [Job, Application, Blog];

async function cleanExpiredTrash() {
  const cutoff = new Date(Date.now() - RETENTION_MS);
  await Promise.all(models.map((model) =>
    model.deleteMany({ deletedAt: { $type: "date", $lte: cutoff } })
  ));
}

async function startTrashCleanup() {
  // TTL handles newly trashed records even while the API is offline.
  // The sweep also covers records trashed before expiry dates were introduced.
  for (const model of models) {
    try {
      await model.collection.createIndex({ trashExpiresAt: 1 }, { expireAfterSeconds: 0, name: "trash_expiry" });
    } catch (error) {
      logger.error("Could not create trash expiry index", { error: error.message });
    }
  }
  const sweep = () => cleanExpiredTrash().catch((error) =>
    logger.error("Trash cleanup failed", { error: error.message })
  );
  await sweep();
  const timer = setInterval(sweep, 60 * 1000);
  timer.unref();
}

module.exports = { RETENTION_MS, cleanExpiredTrash, startTrashCleanup };
