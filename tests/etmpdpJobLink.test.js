const { createJobSchema, updateJobSchema } = require("../validators/jobValidator");
const JobApplication = require("../model/jobApplicationModel");

const job = "507f1f77bcf86cd799439011";
const base = { title: "Analyst", jobDescription: "A sufficiently long description." };

 test("job form types are validated", () => {
  for (const applicationFormType of ["Normal", "Etmpdp"]) {
    expect(createJobSchema.safeParse({ ...base, applicationFormType }).success).toBe(true);
    expect(updateJobSchema.safeParse({ applicationFormType }).success).toBe(true);
  }
  expect(createJobSchema.safeParse({ ...base, applicationFormType: "Unknown" }).success).toBe(false);
  expect(updateJobSchema.safeParse({ status: "Closed" }).success).toBe(true);
});

 test("combined ETMPDP and existing normal applications validate", () => {
  const common = { job, firstname: "Ada", email: "ada@example.com", number: "08012345678", cv_url: "https://example.com/cv.pdf" };
  const etmpdp = new JobApplication({ ...common, applicationFormType: "Etmpdp", fullName: "Ada", qualification: "HND", graduateStatus: "Fresh Graduate", specialization: "Software Engineering", statement: "A statement" });
  expect(etmpdp.validateSync()).toBeUndefined();
  expect(etmpdp.toObject().specialization).toBe("Software Engineering");
  expect(new JobApplication({ ...common, lastname: "Obi" }).validateSync()).toBeUndefined();
  expect(new JobApplication(common).validateSync().errors.lastname).toBeDefined();
});
