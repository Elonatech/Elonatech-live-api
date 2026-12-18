const Job = require("../model/jobModel");
const JobApplication = require("../model/jobApplicationModel");
const Blog = require("../model/blogModel");
const logger = require("../lib/logger");
const { RETENTION_MS } = require("../lib/trashCleanup");

const models = { jobs: Job, applications: JobApplication, blogs: Blog };
const validId = (id) => typeof id === "string" && /^[0-9a-fA-F]{24}$/.test(id);

const run = (action) => async (req, res) => {
  const Model = Object.prototype.hasOwnProperty.call(models, req.params.type) && models[req.params.type];
  if (!Model || (action !== "list" && !validId(req.params.id))) {
    return res.status(400).json({ message: "Invalid trash request." });
  }
  try {
    if (action === "list") {
      const page = Math.max(1, parseInt(req.query.page, 10) || 1);
      const limit = 50;
      const filter = { deletedAt: { $ne: null } };
      const [items, total] = await Promise.all([
        Model.find(filter).sort({ deletedAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
        Model.countDocuments(filter),
      ]);
      return res.json({ items, total, page, totalPages: Math.max(1, Math.ceil(total / limit)) });
    }
    const active = { _id: req.params.id, deletedAt: null };
    const trashed = { _id: req.params.id, deletedAt: { $ne: null } };
    let item;
    if (action === "move") {
      const deletedAt = new Date();
      item = await Model.findOneAndUpdate(active, { $set: { deletedAt, trashExpiresAt: new Date(deletedAt.getTime() + RETENTION_MS) } }, { new: true });
    } else if (action === "restore") {
      const fields = { deletedAt: null };
      if (req.params.type === "jobs" || req.params.type === "blogs") fields.status = req.params.type === "jobs" ? "Draft" : "draft";
      item = await Model.findOneAndUpdate(trashed, { $set: fields, $unset: { trashExpiresAt: 1 } }, { new: true });
    } else {
      item = await Model.findOneAndDelete(trashed);
    }
    if (!item) return res.status(404).json({ message: "Record not found in the expected location." });
    return res.json({ success: true, message: action === "move" ? "Moved to trash." : action === "restore" ? "Restored." : "Permanently deleted." });
  } catch (error) {
    logger.error("Trash operation failed", { error });
    return res.status(500).json({ message: "Could not complete trash operation." });
  }
};

module.exports = { list: run("list"), move: run("move"), restore: run("restore"), purge: run("purge") };
