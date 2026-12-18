jest.mock("../model/jobModel", () => ({ findOneAndUpdate: jest.fn(), findOneAndDelete: jest.fn() }));
jest.mock("../model/jobApplicationModel", () => ({ findOneAndUpdate: jest.fn(), findOneAndDelete: jest.fn() }));
jest.mock("../model/blogModel", () => ({ findOneAndUpdate: jest.fn(), findOneAndDelete: jest.fn() }));
const Job = require("../model/jobModel");
const Blog = require("../model/blogModel");
const App = require("../model/jobApplicationModel");
const trash = require("../controller/trashController");
const id = "507f1f77bcf86cd799439011";
const res = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const req = (type) => ({ params: { type, id }, query: {} });
beforeEach(() => { jest.resetAllMocks(); });
test("moving a job preserves it and its applications", async () => {
  Job.findOneAndUpdate.mockResolvedValue({ _id: id });
  await trash.move(req("jobs"), res());
  expect(Job.findOneAndUpdate).toHaveBeenCalledWith({ _id: id, deletedAt: null },
    { $set: { deletedAt: expect.any(Date), trashExpiresAt: expect.any(Date) } }, { new: true });
  expect(App.findOneAndDelete).not.toHaveBeenCalled();
});
test("restores blogs as drafts and applications without changing status", async () => {
  Blog.findOneAndUpdate.mockResolvedValue({ _id: id });
  App.findOneAndUpdate.mockResolvedValue({ _id: id });
  await trash.restore(req("blogs"), res());
  await trash.restore(req("applications"), res());
  expect(Blog.findOneAndUpdate).toHaveBeenCalledWith({ _id: id, deletedAt: { $ne: null } },
    { $set: { deletedAt: null, status: "draft" }, $unset: { trashExpiresAt: 1 } }, { new: true });
  expect(App.findOneAndUpdate).toHaveBeenCalledWith({ _id: id, deletedAt: { $ne: null } },
    { $set: { deletedAt: null }, $unset: { trashExpiresAt: 1 } }, { new: true });
});
test("permanent deletion only targets trashed records", async () => {
  Job.findOneAndDelete.mockResolvedValue(null);
  const response = res();
  await trash.purge(req("jobs"), response);
  expect(Job.findOneAndDelete).toHaveBeenCalledWith({ _id: id, deletedAt: { $ne: null } });
  expect(response.status).toHaveBeenCalledWith(404);
});
test("rejects unknown types and invalid ids", async () => {
  const response = res();
  await trash.purge({ params: { type: "jobs", id: "invalid" } }, response);
  expect(response.status).toHaveBeenCalledWith(400);
  const other = res();
  await trash.list(req("__proto__"), other);
  expect(other.status).toHaveBeenCalledWith(400);
});
