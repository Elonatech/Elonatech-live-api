const router = require("express").Router();
const { verifyToken } = require("../middleware/Admin");
const trash = require("../controller/trashController");

router.use(verifyToken);
router.get("/:type", trash.list);
router.post("/:type/:id/restore", trash.restore);
router.delete("/:type/:id", trash.purge);
module.exports = router;
