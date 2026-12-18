jest.mock("../model/jobModel", () => ({ findOne: jest.fn() }));
jest.mock("../model/jobApplicationModel", () => ({ create: jest.fn(), updateOne: jest.fn() }));
jest.mock("../model/notificationModel", () => ({ create: jest.fn() }));
jest.mock("../lib/cloudinary", () => ({
  uploader: { upload_stream: (_options, callback) => {
    const { Writable } = require("stream");
    return new Writable({
      write(_chunk, _encoding, done) { done(); },
      final(done) { callback(null, { secure_url: "https://example.com/cv.pdf" }); done(); },
    });
  } },
}));
const Job = require("../model/jobModel");
const JobApplication = require("../model/jobApplicationModel");
const { etmpdpJobEmail } = require("../utils/email");
const id = "507f1f77bcf86cd799439011";
const body = { programPath: "Core", jobId: id, fullName: "Ada Obi", email: "ada@example.com", phone: "08012345678",
  location: "Lagos", qualification: "HND", graduateStatus: "Fresh Graduate",
  specialization: "Software Engineering", statement: "A".repeat(60) };
const file = { buffer: Buffer.from("%PDF-1.4"), mimetype: "application/pdf", size: 8 };
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const originalFetch = global.fetch;
const originalKey = process.env.BREVO_API_KEY;
beforeEach(() => {
  jest.clearAllMocks();
  process.env.BREVO_API_KEY = "test";
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
});
afterAll(() => {
  global.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.BREVO_API_KEY;
  else process.env.BREVO_API_KEY = originalKey;
});
test("saves a verified ETMPDP posting in job applications", async () => {
  Job.findOne.mockReturnValue({ select: () => ({ lean: async () => ({ _id: id, title: "Analyst" }) }) });
  JobApplication.create.mockResolvedValue({ _id: "application", save: jest.fn().mockResolvedValue() });
  const res = response();
  await etmpdpJobEmail({ body, file }, res);
  expect(Job.findOne).toHaveBeenCalledWith({ _id: id, status: "Active", deletedAt: null,
    applicationFormType: { $in: ["Etmpdp", "EtmpdpCore", "EtmpdpIgnite"] } });
  expect(JobApplication.create).toHaveBeenCalledWith(expect.objectContaining({
    job: id, jobTitle: "Analyst", applicationFormType: "Etmpdp", fullName: "Ada Obi",
    firstname: "Ada", lastname: "Obi", specialization: "Software Engineering",
    programPath: "Core", graduateStatus: "Fresh Graduate", cv_url: "https://example.com/cv.pdf",
  }));
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ status: "success" }));
  expect(JSON.parse(global.fetch.mock.calls[0][1].body).htmlContent).toBeTruthy();
  expect(JobApplication.updateOne).toHaveBeenCalledWith({ _id: "application" }, { $set: { emailSent: true }, $unset: { emailDeliveryError: 1 } });
});
test("rejects unavailable postings", async () => {
  Job.findOne.mockReturnValue({ select: () => ({ lean: async () => null }) });
  const res = response();
  await etmpdpJobEmail({ body, file }, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(JobApplication.create).not.toHaveBeenCalled();
});
test("rejects missing fields and invalid CVs", async () => {
  const res = response();
  await etmpdpJobEmail({ body: { ...body, graduateStatus: "" }, file }, res);
  expect(res.status).toHaveBeenCalledWith(400);
  const res2 = response();
  await etmpdpJobEmail({ body, file: { ...file, mimetype: "image/jpeg" } }, res2);
  expect(res2.status).toHaveBeenCalledWith(400);
  expect(Job.findOne).not.toHaveBeenCalled();
});

test("records a safe reason when Brevo rejects a message", async () => {
  Job.findOne.mockReturnValue({ select: () => ({ lean: async () => ({ _id: id, title: "Analyst" }) }) });
  JobApplication.create.mockResolvedValue({ _id: "application" });
  global.fetch.mockResolvedValue({ ok: false, status: 400, text: async () => "email is not valid in to" });
  const res = response();
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await etmpdpJobEmail({ body, file }, res);
    expect(JobApplication.updateOne).toHaveBeenCalledWith(
      { _id: "application" },
      { $set: { emailDeliveryError: "Brevo rejected the applicant email address." } }
    );
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ status: "success" }));
  } finally {
    log.mockRestore();
  }
});

test("rejects a one-letter email suffix before saving", async () => {
  const res = response();
  await etmpdpJobEmail({ body: { ...body, email: "tesyt@hgfc.b" }, file }, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(res.json).toHaveBeenCalledWith({ message: "Please enter a valid email address." });
  expect(Job.findOne).not.toHaveBeenCalled();
});

test("saves Ignite track and academic status without Core fields", async () => {
  Job.findOne.mockReturnValue({ select: () => ({ lean: async () => ({ _id: id, title: "Analyst" }) }) });
  JobApplication.create.mockResolvedValue({ _id: "application" });
  const res = response();
  await etmpdpJobEmail({ body: { ...body, programPath: "Ignite", qualification: undefined,
    graduateStatus: undefined, programTrack: "Not Sure Yet", academicStatus: "Final Year Student" }, file }, res);
  expect(JobApplication.create).toHaveBeenCalledWith(expect.objectContaining({
    programPath: "Ignite", programTrack: "Not Sure Yet", academicStatus: "Final Year Student",
    qualification: undefined, graduateStatus: undefined,
  }));
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ status: "success" }));
});

test("requires the selected path's fields", async () => {
  const res = response();
  await etmpdpJobEmail({ body: { ...body, programPath: "Ignite" }, file }, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(Job.findOne).not.toHaveBeenCalled();
});

test("saves an optional Siwes letter for Ignite", async () => {
  Job.findOne.mockReturnValue({ select: () => ({ lean: async () => ({ _id: id, title: "Analyst" }) }) });
  JobApplication.create.mockResolvedValue({ _id: "application" });
  const res = response();
  await etmpdpJobEmail({ body: { ...body, programPath: "Ignite", programTrack: "Foundation", academicStatus: "Currently on SIWES" }, files: { file: [file], siwesLetter: [{ ...file, mimetype: "image/jpeg" }] } }, res);
  expect(JobApplication.create).toHaveBeenCalledWith(expect.objectContaining({ programPath: "Ignite", siwesLetter_url: "https://example.com/cv.pdf" }));
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ status: "success" }));
});
test("rejects a Siwes letter for Core", async () => {
  const res = response();
  await etmpdpJobEmail({ body, files: { file: [file], siwesLetter: [file] } }, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(JobApplication.create).not.toHaveBeenCalled();
});