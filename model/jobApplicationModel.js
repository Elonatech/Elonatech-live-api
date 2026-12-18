const mongoose = require("mongoose");

const jobApplicationSchema = new mongoose.Schema(
  {
    deletedAt: { type: Date, default: null, index: true },
    trashExpiresAt: { type: Date },
    job: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Job",
      required: true
    },

    // Snapshot of the job title at time of application, so the record still
    // reads correctly even if the posting is later edited or deleted.
    jobTitle: { type: String },

    applicationFormType: { type: String, enum: ["Normal", "Etmpdp"], default: "Normal" },
    fullName: { type: String },
    firstname: { type: String, required: true },
    lastname: { type: String, required: function () { return this.applicationFormType !== "Etmpdp"; } },
    qualification: { type: String },
    graduateStatus: { type: String },
    programPath: { type: String, enum: ["Core", "Ignite"] },
    programTrack: { type: String },
    academicStatus: { type: String },
    specialization: { type: String },
    statement: { type: String },
    email: { type: String, required: true },
    number: { type: String, required: true },
    gender: { type: String },
    address: { type: String },
    dob: { type: String },
    skill: { type: [String], default: [] },
    letter: { type: String },

    // The applicant's current employment status from the form (e.g.
    // "Unemployed"). Deliberately NOT `status` — that field below is the
    // admin's review workflow and has its own enum.
    employmentStatus: { type: String },

    siwesLetter_url: { type: String },
    cv_url: {
      type: String,
      required: true
    },

    status: {
      type: String,
      enum: ["Pending", "In Review", "Reviewed", "Accepted", "Rejected"],
      default: "Pending"
    },

    emailSent: { type: Boolean, default: false },
    emailDeliveryError: { type: String },
  },
  { timestamps: true }
);

const JobApplication = mongoose.model("JobApplication", jobApplicationSchema);

module.exports = JobApplication;
