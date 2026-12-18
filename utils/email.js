

// ── Email transport: Brevo HTTP API ──────────────────────────────────────────
// We send over Brevo's HTTPS API (port 443) rather than SMTP, because Render
// blocks outbound SMTP connections (ports 465/587) — the SMTP relay timed out
// from Render with ETIMEDOUT even though it worked locally. The HTTP API uses
// the normal HTTPS port, which Render never blocks.
//
// BREVO_API_KEY = generated in Brevo → SMTP & API → "API keys & MCP" tab
//                 (starts with "xkeysib-"). Different from the SMTP key.
//
// `transporter.sendMail(mailOptions)` keeps the same nodemailer-style
// interface so every existing call site works unchanged.

const BREVO_API_URL = "https://api.brevo.com/v3/smtp/email";

// Accepts "Name <email@x>" or "email@x" and returns Brevo's { email, name? }
const parseAddress = (addr) => {
  if (!addr) return null;
  const m = String(addr).match(/^\s*(.*?)\s*<\s*([^>]+)\s*>\s*$/);
  if (m) return { email: m[2], name: m[1] || undefined };
  return { email: String(addr).trim() };
};

const toAddressList = (val) => {
  if (!val) return undefined;
  const arr = Array.isArray(val) ? val : [val];
  const list = arr.map(parseAddress).filter(Boolean);
  return list.length ? list : undefined;
};

const transporter = {
  async sendMail(mailOptions) {
    const apiKey = process.env.BREVO_API_KEY;
    if (!apiKey) {
      throw new Error("BREVO_API_KEY is not set");
    }

    const payload = {
      sender: parseAddress(mailOptions.from),
      to: toAddressList(mailOptions.to),
      subject: mailOptions.subject,
      htmlContent: mailOptions.html,
    };

    const bcc = toAddressList(mailOptions.bcc);
    if (bcc) payload.bcc = bcc;

    const replyTo = parseAddress(mailOptions.replyTo);
    if (replyTo) payload.replyTo = replyTo;

    // nodemailer attachments -> Brevo attachments. Our attachments are already
    // base64 (content is a base64 string with encoding: 'base64').
    if (Array.isArray(mailOptions.attachments) && mailOptions.attachments.length) {
      payload.attachment = mailOptions.attachments.map((a) => ({
        name: a.filename,
        content: a.encoding === "base64" ? a.content : Buffer.from(a.content).toString("base64"),
      }));
    }

    const res = await fetch(BREVO_API_URL, {
      method: "POST",
      headers: {
        "api-key": apiKey,
        "Content-Type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Brevo API ${res.status}: ${body}`);
    }

    return res.json();
  },
};

// Single source of truth for the sender address. Set EMAIL_FROM in the
// environment to a Brevo-verified sender (a single verified email while the
// domain DNS propagates; switch to noreply@elonatech.com.ng once the domain
// is authenticated). Falls back to the domain address if unset.
const EMAIL_FROM = process.env.EMAIL_FROM || "noreply@elonatech.com.ng";

// Shared across every public form handler below — required-field presence was
// already checked per form, but none of them checked the email was actually
// well-formed before using it as the send-to address and DB record.
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const cloudinary = require('../lib/cloudinary');
const streamifier = require('streamifier');
const Order = require('../model/orderModel');
const EtmpdpApplication = require('../model/etmpdpApplicationModel');
const Quote = require('../model/quoteModel');
const Job = require('../model/jobModel');
const JobApplication = require('../model/jobApplicationModel');
const Consultation = require('../model/consultationModel');
const Contact = require('../model/contactModel');
const Retainership = require('../model/retainerModel');
const Notification = require('../model/notificationModel');

// Uploads a file buffer (PDF or image) to Cloudinary as a raw asset and
// resolves with its download URL. Used to persist application CVs / letters so
// admins can retrieve them from the dashboard even if the email never sends.
const uploadBufferToCloudinary = (buffer, folder = "etmpdp") =>
  new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      { folder, resource_type: "raw" },
      (error, result) => (error ? reject(error) : resolve(result.secure_url))
    );
    streamifier.createReadStream(buffer).pipe(stream);
  });

// Builds the applicant-facing confirmation email for ETMPDP training
// applications (Regular and Ignite). This is separate from the internal
// notification sent to etmpdp.mentorship@elonatech.com.ng — that one alerts the team,
// this one lets the applicant know their submission was received.
const buildEtmpdpConfirmationEmail = ({ fullName, programLabel }) => `<!DOCTYPE html>
  <html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" lang="en">
  <head>
    <title>Application Received</title>
    <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch><o:AllowPNG/></o:OfficeDocumentSettings></xml><![endif]-->
    <!--[if !mso]><!-->
    <link href="https://fonts.googleapis.com/css2?family=Oswald:wght@400;600;700&family=Oxygen:wght@300;400;700&display=swap" rel="stylesheet" type="text/css">
    <!--<![endif]-->
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; padding: 0; }
      a[x-apple-data-detectors] { color: inherit !important; text-decoration: inherit !important; }
      #MessageViewBody a { color: inherit; text-decoration: none; }
      p { line-height: inherit; }
    </style>
  </head>
  <body style="background-color: #e8ecf0; margin: 0; padding: 0; -webkit-text-size-adjust: none; text-size-adjust: none;">
    <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
      style="mso-table-lspace:0pt; mso-table-rspace:0pt; background-color:#e8ecf0;">
      <tbody><tr><td style="padding: 24px 0;">
        <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
          style="mso-table-lspace:0pt; mso-table-rspace:0pt; width:620px; max-width:100%; margin:0 auto; border-radius:8px 8px 0 0; overflow:hidden; background-color:#1a3a6b;">
          <tbody><tr>
            <td style="padding: 28px 40px; text-align:center;">
              <img src="https://elonatech.com.ng/static/media/elonatech.c6083e7d06b4cbab7d90.png"
                width="180" height="auto" alt="Elonatech" style="display:block; margin:0 auto 16px; height:auto; border:0;">
              <h1 style="margin:0; color:#ffffff; font-family: Oswald, sans-serif; font-size:26px; font-weight:700; line-height:1.2;">
                Application Received
              </h1>
            </td>
          </tr></tbody>
        </table>
        <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
          style="mso-table-lspace:0pt; mso-table-rspace:0pt; width:620px; max-width:100%; margin:0 auto; background-color:#ffffff;">
          <tbody><tr><td style="padding: 32px 40px;">
            <p style="margin:0 0 16px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:15px; color:#222222;">Hi ${fullName},</p>
            <p style="margin:0 0 16px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#333333; line-height:1.7;">
              Thank you for applying to the <strong>${programLabel}</strong>. We've received your application and our team will review it shortly. If you're shortlisted, we'll reach out using the contact details you provided.
            </p>
            <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#333333;">
              &mdash; The Elonatech Mentorship Team
            </p>
          </td></tr></tbody>
        </table>
        <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
          style="mso-table-lspace:0pt; mso-table-rspace:0pt; width:620px; max-width:100%; margin:0 auto; background-color:#11253d; border-radius:0 0 8px 8px; overflow:hidden;">
          <tbody><tr>
            <td style="padding: 24px 40px; text-align:center;">
              <p style="margin:0 0 4px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:12px; font-weight:700; color:#ffffff;">
                Elonatech Nigeria Limited &copy; ${new Date().getFullYear()} &mdash; All rights reserved
              </p>
              <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:11px; color:#7a9cc4;">
                You can view our <a href="http://www.elonatech.com.ng/policy" target="_blank" rel="noopener" style="color:#56B500; text-decoration:underline;">Privacy Policy</a>.
              </p>
            </td>
          </tr></tbody>
        </table>
      </td></tr></tbody>
    </table>
  </body>
  </html>`;

/* ── Residential Experience interest acknowledgement ──────────────────────
   Sent to an ETMPDP applicant (Core or Ignite) ONLY when they ticked
   "Yes — I'm interested in the Residential Experience" on the form.
   PLACEHOLDER COPY — replace the body text once the Residential Experience
   details are finalised. */
const buildResidentialInterestEmail = ({ fullName, program }) => `<!DOCTYPE html>
  <html lang="en">
  <head>
    <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <link href="https://fonts.googleapis.com/css2?family=Oswald:wght@400;600;700&family=Oxygen:wght@300;400;700&display=swap" rel="stylesheet" type="text/css">
  </head>
  <body style="background-color:#e8ecf0; margin:0; padding:0;">
    <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="background-color:#e8ecf0;">
      <tbody><tr><td style="padding:24px 0;">
        <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
          style="width:620px; max-width:100%; margin:0 auto; border-radius:8px 8px 0 0; overflow:hidden; background-color:#1a3a6b;">
          <tbody><tr>
            <td style="padding:28px 40px; text-align:center;">
              <img src="https://elonatech.com.ng/static/media/elonatech.c6083e7d06b4cbab7d90.png"
                width="180" height="auto" alt="Elonatech" style="display:block; margin:0 auto 16px; height:auto; border:0;">
              <h1 style="margin:0; color:#ffffff; font-family:Oswald, sans-serif; font-size:26px; font-weight:700; line-height:1.2;">
                Residential Experience
              </h1>
            </td>
          </tr></tbody>
        </table>
        <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
          style="width:620px; max-width:100%; margin:0 auto; background-color:#ffffff;">
          <tbody><tr><td style="padding:32px 40px;">
            <p style="margin:0 0 16px; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:15px; color:#222222;">Hi ${fullName},</p>
            <p style="margin:0 0 16px; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#333333; line-height:1.7;">
              Thank you &mdash; we&rsquo;ve noted your interest in the optional <strong>Residential Experience</strong> for ${program}.
            </p>
            <p style="margin:0 0 16px; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#333333; line-height:1.7;">
              The Residential Experience is a separate, optional arrangement for participants attending onsite. We&rsquo;ll be in touch with the full details &mdash; availability, terms and pricing &mdash; and will confirm the next steps with you directly.
            </p>
            <p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#333333;">
              &mdash; The Elonatech Mentorship Team
            </p>
          </td></tr></tbody>
        </table>
        <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
          style="width:620px; max-width:100%; margin:0 auto; background-color:#11253d; border-radius:0 0 8px 8px; overflow:hidden;">
          <tbody><tr>
            <td style="padding:24px 40px; text-align:center;">
              <p style="margin:0 0 4px; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:12px; font-weight:700; color:#ffffff;">
                Elonatech Nigeria Limited &copy; ${new Date().getFullYear()} &mdash; All rights reserved
              </p>
              <p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:11px; color:#7a9cc4;">
                You can view our <a href="http://www.elonatech.com.ng/policy" target="_blank" rel="noopener" style="color:#56B500; text-decoration:underline;">Privacy Policy</a>.
              </p>
            </td>
          </tr></tbody>
        </table>
      </td></tr></tbody>
    </table>
  </body>
  </html>`;

/* Fire the residential-interest acknowledgement. Never throws — a failure
   here must not affect the application submission or its main notification. */
const sendResidentialInterestEmail = async ({ toEmail, fullName, program }) => {
  try {
    if (!toEmail) return;
    await transporter.sendMail({
      from: EMAIL_FROM,
      to: toEmail,
      subject: `ETMPDP Residential Experience — we've noted your interest`,
      html: buildResidentialInterestEmail({ fullName, program }),
    });
    console.log("Residential-interest email sent to", toEmail);
  } catch (error) {
    console.error("Residential-interest email failed:", error);
  }
};

/* True when a form's residentialInterest value means "yes, interested". */
const wantsResidential = (value) =>
  typeof value === "string" && value.trim().toLowerCase().startsWith("yes");

const jobEmail = async (req, res) => {

  try {

    let { firstname, lastname, email, number, gender, address, dob, category, status, letter, skill, jobId } = req.body;

    let parsedSkills = [];
    if (typeof skill === "string") {
      parsedSkills = skill.split(',').map(s => s.trim()).filter(s => s !== "");
    } else if (Array.isArray(skill)) {
      parsedSkills = skill;
    }

    console.log('Type of skills:', typeof skill);
    console.log('Parsed skills array:', parsedSkills);

    const safeLetter = letter && letter.trim() !== ""
      ? letter
      : "<p><em>No cover letter provided.</em></p>";

    if (!firstname || !lastname || !email || !number || !category || !status || !gender || !address || !dob || parsedSkills.length === 0) {
      return res.status(400).json({
        message: "Please ensure all fields are filled correctly",
      });
    }

    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: "Please enter a valid email address" });
    }

    if (req.fileValidationError) {
      return res.status(400).json({ message: "Invalid File Type Pdf Only" });
    }

    const file = req.file

    if (!file) {
      return res.status(400).json({ message: "No File Received" });
    }

    if (!jobId) {
      return res.status(400).json({ message: "No job selected for this application" });
    }

    // Upload the CV and persist the application FIRST, so a failed
    // notification email never loses the applicant or their CV.
    let application;
    try {
      const job = await Job.findById(jobId);
      // A Draft is not published, so nobody can apply to it (same answer as a job that does not exist)
      if (!job || job.deletedAt || job.status === "Draft") {
        return res.status(404).json({ message: "That job posting no longer exists" });
      }
      if (job.applicationFormType && job.applicationFormType !== "Normal") {
        return res.status(400).json({ message: "Please use the application form for this position." });
      }
      // Closed jobs stay viewable but no longer take applications
      if (job.status === "Closed") {
        return res.status(400).json({ message: "This position is closed and is no longer accepting applications" });
      }

      const cv_url = await uploadBufferToCloudinary(file.buffer, "job-applications");
      application = await JobApplication.create({
        job: job._id,
        jobTitle: job.title,
        firstname, lastname, email, number, gender, address, dob,
        skill: parsedSkills,
        letter,
        employmentStatus: status,
        cv_url,
      });

      try {
        await Notification.create({
          type: "NEW_JOB_APPLICATION",
          message: `${firstname} ${lastname} applied for "${job.title}"`,
          link: `/dashboard/job-applications?id=${application._id}`,
          relatedId: application._id,
        });
      } catch (notifyError) {
        console.error("Notification create error:", notifyError);
      }
    } catch (error) {
      console.error("Job application save error:", error);
      return res.status(500).json({ message: "Could not submit your application. Please try again." });
    }

    const mailOptions = {
      from: EMAIL_FROM,
      // replyTo: 'noreply@elonatech.com.ng',
      to: email,
      bcc: ["recruitment@elonatech.com.ng"],
      subject: `New Job Application — ${firstname} ${lastname}`,
      html: `<!DOCTYPE html>
        <html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" lang="en">
        <head>
          <title>New Job Application</title>
          <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch><o:AllowPNG/></o:OfficeDocumentSettings></xml><![endif]-->
          <!--[if !mso]><!-->
          <link href="https://fonts.googleapis.com/css2?family=Oswald:wght@400;600;700&family=Oxygen:wght@300;400;700&display=swap" rel="stylesheet" type="text/css">
          <!--<![endif]-->
          <style>
            * { box-sizing: border-box; }
            body { margin: 0; padding: 0; }
            a[x-apple-data-detectors] { color: inherit !important; text-decoration: inherit !important; }
            #MessageViewBody a { color: inherit; text-decoration: none; }
            p { line-height: inherit; }
            .image_block img+div { display: none; }
            @media (max-width: 640px) {
              .row-content { width: 100% !important; }
              .stack .column { width: 100%; display: block; }
              .field-row td { display: block !important; width: 100% !important; }
            }
          </style>
        </head>
        <body style="background-color:#e8ecf0;margin:0;padding:0;-webkit-text-size-adjust:none;text-size-adjust:none;">
          <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
            style="mso-table-lspace:0pt;mso-table-rspace:0pt;background-color:#e8ecf0;">
            <tbody><tr><td style="padding:24px 0;">
              <!-- HEADER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;border-radius:8px 8px 0 0;overflow:hidden;background-color:#1a3a6b;">
                <tbody><tr>
                  <td style="padding:28px 40px;text-align:center;">
                    <img src="https://elonatech.com.ng/static/media/elonatech.c6083e7d06b4cbab7d90.png"
                      width="180" height="auto" alt="Elonatech" style="display:block;margin:0 auto 16px;height:auto;border:0;">
                    <div style="display:inline-block;background-color:#f0a500;border-radius:4px;padding:4px 14px;margin-bottom:12px;">
                      <span style="font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;">Job Application</span>
                    </div>
                    <h1 style="margin:0;color:#ffffff;font-family:Oswald,sans-serif;font-size:28px;font-weight:700;line-height:1.2;">New Job Application</h1>
                    <p style="margin:8px 0 0;color:#a8c4e8;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;">Submitted on ${new Date().toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- SUMMARY BAND -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#f0a500;">
                <tbody><tr>
                  <td style="padding:14px 40px;text-align:center;">
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:15px;font-weight:700;color:#1a3a6b;">${firstname} ${lastname} &mdash; ${category}</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- BODY CARD -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#ffffff;">
                <tbody><tr><td style="padding:32px 40px;">
                  <p style="margin:0 0 20px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Applicant Details</p>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">First Name</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${firstname}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Last Name</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${lastname}</p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Email Address</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;"><a href="mailto:${email}" style="color:#1a3a6b;text-decoration:none;">${email}</a></p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Phone Number</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${number}</p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Gender</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${gender}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Date of Birth</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${dob}</p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Job Category</p>
                        <p style="margin:0;"><span style="display:inline-block;background-color:#e8f0fc;color:#1a3a6b;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;font-weight:600;padding:4px 10px;border-radius:20px;">${category}</span></p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Current Status</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${status}</p></td>
                    </tr></tbody>
                  </table>
                  <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td style="padding:12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Residential Address</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${address}</p></td>
                    </tr></tbody>
                  </table>
                  <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td style="padding:12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Skills</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${parsedSkills.join(", ")}</p></td>
                    </tr></tbody>
                  </table><p style="margin:20px 0 10px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Cover Letter</p>
                  <div style="background-color:#f7f9fc;border-left:4px solid #1a3a6b;border-radius:0 6px 6px 0;padding:18px 20px;">
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#333333;line-height:1.8;">${safeLetter}</p>
                  </div><p style="margin:16px 0 0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:12px;color:#888888;font-style:italic;">CV / Resume is attached to this email.</p>
                </td></tr></tbody>
              </table>
              <!-- FOOTER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#11253d;border-radius:0 0 8px 8px;overflow:hidden;">
                <tbody><tr>
                  <td style="padding:24px 40px;text-align:center;">
                    <table border="0" cellpadding="0" cellspacing="0" role="presentation" align="center"
                      style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin:0 auto 16px;">
                      <tbody><tr>
                        <td style="padding:0 4px;"><a href="https://www.facebook.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/facebook@2x.png" width="28" height="28" alt="Facebook" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.instagram.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/instagram@2x.png" width="28" height="28" alt="Instagram" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.threads.com/@elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/threads@2x.png" width="28" height="28" alt="Threads" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.tiktok.com/@.elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/tiktok@2x.png" width="28" height="28" alt="TikTok" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.twitter.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/twitter@2x.png" width="28" height="28" alt="Twitter" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.linkedin.com/company/elonatech/" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/linkedin@2x.png" width="28" height="28" alt="LinkedIn" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.youtube.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/youtube@2x.png" width="28" height="28" alt="YouTube" style="display:block;border:0;"></a></td>
                      </tr></tbody>
                    </table>
                    <p style="margin:0 0 4px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:12px;font-weight:700;color:#ffffff;">
                      Elonatech Nigeria Limited &copy; ${new Date().getFullYear()} &mdash; All rights reserved
                    </p>
                    <p style="margin:0 0 8px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      You can view our <a href="http://www.elonatech.com.ng/policy" target="_blank" rel="noopener" style="color:#56B500;text-decoration:underline;">Privacy Policy</a>.
                    </p>
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      This email was sent to <a href="mailto:${email}" style="color:#7a9cc4;text-decoration:underline;">${email}</a>
                    </p>
                  </td>
                </tr></tbody>
              </table>
            </td></tr></tbody>
          </table>
        </body>
        </html>`,
      attachments: file ? [{
        filename: file.originalname,
        content: file.buffer.toString('base64'),
        encoding: 'base64'
      }] : []
    }

    try {
      await transporter.sendMail(mailOptions);
      application.emailSent = true;
      await application.save();
    } catch (error) {
      // Application already saved — a failed email is not a failed submission.
      console.error("Job application email error:", error);
    }

    res.json({
      status: "success",
      message: "Application submitted successfully"
    });

  } catch (error) {
    console.error("Job application handler error:", error);
    res.status(500).json({
      status: "error",
      message: "Failed to send email"
    });
  }
}

const quoteEmail = async (req, res) => {

  try {
    const { fullname, email, company, number, project, location, letter } = req.body;

    if (!fullname || !company || !email || !number || !project || !location || !letter) {
      return res.status(400).send("Please Fill All Fields")
    }

    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).json({ message: "Please enter a valid email address" });
    }

    // Persist the quote request FIRST so a failed notification email never
    // loses the lead. The form's `letter` maps to the model's `description`.
    let quote;
    try {
      quote = await Quote.create({
        fullname, email, number, company, project, location,
        description: letter,
      });
    } catch (error) {
      console.error("Quote save error:", error);
      return res.status(500).json({ status: "error", message: "Could not submit your request. Please try again." });
    }

    const mailOptions = {
      from: EMAIL_FROM,
      replyTo: "noreply@elonatech.com.ng",
      to: email,
      bcc: ["info@elonatech.com.ng"],
      subject: `Quote Request — ${fullname}`,
      html: `<!DOCTYPE html>
        <html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" lang="en">
        <head>
          <title>Quote Request</title>
          <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch><o:AllowPNG/></o:OfficeDocumentSettings></xml><![endif]-->
          <!--[if !mso]><!-->
          <link href="https://fonts.googleapis.com/css2?family=Oswald:wght@400;600;700&family=Oxygen:wght@300;400;700&display=swap" rel="stylesheet" type="text/css">
          <!--<![endif]-->
          <style>
            * { box-sizing: border-box; }
            body { margin: 0; padding: 0; }
            a[x-apple-data-detectors] { color: inherit !important; text-decoration: inherit !important; }
            #MessageViewBody a { color: inherit; text-decoration: none; }
            p { line-height: inherit; }
            .image_block img+div { display: none; }
            @media (max-width: 640px) {
              .row-content { width: 100% !important; }
              .stack .column { width: 100%; display: block; }
              .field-row td { display: block !important; width: 100% !important; }
            }
          </style>
        </head>
        <body style="background-color:#e8ecf0;margin:0;padding:0;-webkit-text-size-adjust:none;text-size-adjust:none;">
          <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
            style="mso-table-lspace:0pt;mso-table-rspace:0pt;background-color:#e8ecf0;">
            <tbody><tr><td style="padding:24px 0;">
              <!-- HEADER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;border-radius:8px 8px 0 0;overflow:hidden;background-color:#1a3a6b;">
                <tbody><tr>
                  <td style="padding:28px 40px;text-align:center;">
                    <img src="https://elonatech.com.ng/static/media/elonatech.c6083e7d06b4cbab7d90.png"
                      width="180" height="auto" alt="Elonatech" style="display:block;margin:0 auto 16px;height:auto;border:0;">
                    <div style="display:inline-block;background-color:#f0a500;border-radius:4px;padding:4px 14px;margin-bottom:12px;">
                      <span style="font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;">Quote Request</span>
                    </div>
                    <h1 style="margin:0;color:#ffffff;font-family:Oswald,sans-serif;font-size:28px;font-weight:700;line-height:1.2;">Quote Request</h1>
                    <p style="margin:8px 0 0;color:#a8c4e8;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;">Submitted on ${new Date().toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- SUMMARY BAND -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#f0a500;">
                <tbody><tr>
                  <td style="padding:14px 40px;text-align:center;">
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:15px;font-weight:700;color:#1a3a6b;">${fullname} &mdash; ${company}</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- BODY CARD -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#ffffff;">
                <tbody><tr><td style="padding:32px 40px;">
                  <p style="margin:0 0 20px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Request Details</p>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Full Name</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${fullname}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Email Address</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;"><a href="mailto:${email}" style="color:#1a3a6b;text-decoration:none;">${email}</a></p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Company</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${company}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Phone Number</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${number}</p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Project Type</p>
                        <p style="margin:0;"><span style="display:inline-block;background-color:#e8f0fc;color:#1a3a6b;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;font-weight:600;padding:4px 10px;border-radius:20px;">${project}</span></p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Location</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${location}</p></td>
                    </tr></tbody>
                  </table><p style="margin:20px 0 10px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Project Brief</p>
                  <div style="background-color:#f7f9fc;border-left:4px solid #1a3a6b;border-radius:0 6px 6px 0;padding:18px 20px;">
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#333333;line-height:1.8;">${letter}</p>
                  </div>
                </td></tr></tbody>
              </table>
              <!-- FOOTER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#11253d;border-radius:0 0 8px 8px;overflow:hidden;">
                <tbody><tr>
                  <td style="padding:24px 40px;text-align:center;">
                    <table border="0" cellpadding="0" cellspacing="0" role="presentation" align="center"
                      style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin:0 auto 16px;">
                      <tbody><tr>
                        <td style="padding:0 4px;"><a href="https://www.facebook.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/facebook@2x.png" width="28" height="28" alt="Facebook" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.instagram.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/instagram@2x.png" width="28" height="28" alt="Instagram" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.threads.com/@elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/threads@2x.png" width="28" height="28" alt="Threads" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.tiktok.com/@.elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/tiktok@2x.png" width="28" height="28" alt="TikTok" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.twitter.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/twitter@2x.png" width="28" height="28" alt="Twitter" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.linkedin.com/company/elonatech/" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/linkedin@2x.png" width="28" height="28" alt="LinkedIn" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.youtube.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/youtube@2x.png" width="28" height="28" alt="YouTube" style="display:block;border:0;"></a></td>
                      </tr></tbody>
                    </table>
                    <p style="margin:0 0 4px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:12px;font-weight:700;color:#ffffff;">
                      Elonatech Nigeria Limited &copy; ${new Date().getFullYear()} &mdash; All rights reserved
                    </p>
                    <p style="margin:0 0 8px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      You can view our <a href="http://www.elonatech.com.ng/policy" target="_blank" rel="noopener" style="color:#56B500;text-decoration:underline;">Privacy Policy</a>.
                    </p>
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      This email was sent to <a href="mailto:${email}" style="color:#7a9cc4;text-decoration:underline;">${email}</a>
                    </p>
                  </td>
                </tr></tbody>
              </table>
            </td></tr></tbody>
          </table>
        </body>
        </html>`
    }

    try {
      await transporter.sendMail(mailOptions);
      quote.emailSent = true;
      await quote.save();
      console.log("Email sent successfully");
    } catch (error) {
      // Quote already saved — a failed email is not a failed request.
      console.error("Quote email error:", error);
    }

    return res.json({
      status: "success",
      message: "Quote request sent successfully"
    });

  } catch (error) {
    console.error("Quote handler error:", error);
    res.status(500).json({
      status: "error",
      message: "Failed to send email"
    });
  }
}

const consultEmail = async (req, res) => {

  const { name, email, occupation, challenge, business, cost, invest } = req.body;


  if (!name) {
    return res.status(400).send("Name is Required")
  }

  if (!email) {
    return res.status(400).send("Email is Required")
  }
  if (!EMAIL_REGEX.test(email)) {
    return res.status(400).send("Please enter a valid email address")
  }

  if (!occupation) {
    return res.status(400).send("What you do is Required")
  }
  if (!challenge) {
    return res.status(400).send("Challenges is Required")
  }
  if (!business) {
    return res.status(400).send("Business is Required")
  }
  if (!cost) {
    return res.status(400).send("Cost is Required")
  }
  if (!invest) {
    return res.status(400).send("Invest is Required")
  }


  let consultation;
  try {
    consultation = await Consultation.create({
      name, email, occupation, challenge, business, cost, invest
    });
  } catch (error) {
    console.error("Consultation save error:", error);
    return res.status(500).json({ status: "error", message: "Could not submit your request. Please try again." });
  }


  const mailOptions = {
    from: EMAIL_FROM,
    replyTo: "noreply@elonatech.com.ng",
    to: email,
    bcc: ["info@elonatech.com.ng"],
    subject: `Consultation Request — ${name}`,
    html: `<!DOCTYPE html>
        <html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" lang="en">
        <head>
          <title>Consultation Request</title>
          <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch><o:AllowPNG/></o:OfficeDocumentSettings></xml><![endif]-->
          <!--[if !mso]><!-->
          <link href="https://fonts.googleapis.com/css2?family=Oswald:wght@400;600;700&family=Oxygen:wght@300;400;700&display=swap" rel="stylesheet" type="text/css">
          <!--<![endif]-->
          <style>
            * { box-sizing: border-box; }
            body { margin: 0; padding: 0; }
            a[x-apple-data-detectors] { color: inherit !important; text-decoration: inherit !important; }
            #MessageViewBody a { color: inherit; text-decoration: none; }
            p { line-height: inherit; }
            .image_block img+div { display: none; }
            @media (max-width: 640px) {
              .row-content { width: 100% !important; }
              .stack .column { width: 100%; display: block; }
              .field-row td { display: block !important; width: 100% !important; }
            }
          </style>
        </head>
        <body style="background-color:#e8ecf0;margin:0;padding:0;-webkit-text-size-adjust:none;text-size-adjust:none;">
          <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
            style="mso-table-lspace:0pt;mso-table-rspace:0pt;background-color:#e8ecf0;">
            <tbody><tr><td style="padding:24px 0;">
              <!-- HEADER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;border-radius:8px 8px 0 0;overflow:hidden;background-color:#1a3a6b;">
                <tbody><tr>
                  <td style="padding:28px 40px;text-align:center;">
                    <img src="https://elonatech.com.ng/static/media/elonatech.c6083e7d06b4cbab7d90.png"
                      width="180" height="auto" alt="Elonatech" style="display:block;margin:0 auto 16px;height:auto;border:0;">
                    <div style="display:inline-block;background-color:#f0a500;border-radius:4px;padding:4px 14px;margin-bottom:12px;">
                      <span style="font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;">Consultation</span>
                    </div>
                    <h1 style="margin:0;color:#ffffff;font-family:Oswald,sans-serif;font-size:28px;font-weight:700;line-height:1.2;">Consultation Request</h1>
                    <p style="margin:8px 0 0;color:#a8c4e8;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;">Submitted on ${new Date().toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- SUMMARY BAND -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#f0a500;">
                <tbody><tr>
                  <td style="padding:14px 40px;text-align:center;">
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:15px;font-weight:700;color:#1a3a6b;">${name} &mdash; ${occupation}</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- BODY CARD -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#ffffff;">
                <tbody><tr><td style="padding:32px 40px;">
                  <p style="margin:0 0 20px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Consultation Details</p>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Full Name</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${name}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Email Address</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;"><a href="mailto:${email}" style="color:#1a3a6b;text-decoration:none;">${email}</a></p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Occupation</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${occupation}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Business Stage</p>
                        <p style="margin:0;"><span style="display:inline-block;background-color:#e8f0fc;color:#1a3a6b;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;font-weight:600;padding:4px 10px;border-radius:20px;">${business}</span></p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Budget</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${cost}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Willing to Invest</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${invest}</p></td>
                    </tr></tbody>
                  </table><p style="margin:20px 0 10px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Key Challenges</p>
                  <div style="background-color:#f7f9fc;border-left:4px solid #1a3a6b;border-radius:0 6px 6px 0;padding:18px 20px;">
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#333333;line-height:1.8;">${challenge}</p>
                  </div>
                </td></tr></tbody>
              </table>
              <!-- FOOTER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#11253d;border-radius:0 0 8px 8px;overflow:hidden;">
                <tbody><tr>
                  <td style="padding:24px 40px;text-align:center;">
                    <table border="0" cellpadding="0" cellspacing="0" role="presentation" align="center"
                      style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin:0 auto 16px;">
                      <tbody><tr>
                        <td style="padding:0 4px;"><a href="https://www.facebook.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/facebook@2x.png" width="28" height="28" alt="Facebook" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.instagram.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/instagram@2x.png" width="28" height="28" alt="Instagram" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.threads.com/@elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/threads@2x.png" width="28" height="28" alt="Threads" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.tiktok.com/@.elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/tiktok@2x.png" width="28" height="28" alt="TikTok" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.twitter.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/twitter@2x.png" width="28" height="28" alt="Twitter" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.linkedin.com/company/elonatech/" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/linkedin@2x.png" width="28" height="28" alt="LinkedIn" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.youtube.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/youtube@2x.png" width="28" height="28" alt="YouTube" style="display:block;border:0;"></a></td>
                      </tr></tbody>
                    </table>
                    <p style="margin:0 0 4px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:12px;font-weight:700;color:#ffffff;">
                      Elonatech Nigeria Limited &copy; ${new Date().getFullYear()} &mdash; All rights reserved
                    </p>
                    <p style="margin:0 0 8px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      You can view our <a href="http://www.elonatech.com.ng/policy" target="_blank" rel="noopener" style="color:#56B500;text-decoration:underline;">Privacy Policy</a>.
                    </p>
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      This email was sent to <a href="mailto:${email}" style="color:#7a9cc4;text-decoration:underline;">${email}</a>
                    </p>
                  </td>
                </tr></tbody>
              </table>
            </td></tr></tbody>
          </table>
        </body>
        </html>`,
  }

  try {
    await transporter.sendMail(mailOptions);
    consultation.emailSent = true;
    await consultation.save();
    console.log("Email sent successfully");
  } catch (error) {
    // Consultation already saved — a failed email is not a failed request.
    console.error("Consultation email error:", error);
  }

  return res.json({
    status: "success",
    message: "Consultation request sent successfully"
  });
}

const contactEmail = async (req, res) => {

  const { name, email, subject, number, message } = req.body;


  if (!name) {
    return res.status(400).send("Name is Required")
  }
  if (!email) {
    return res.status(400).send("Email is Required")
  }
  if (!EMAIL_REGEX.test(email)) {
    return res.status(400).send("Please enter a valid email address")
  }

  if (!subject) {
    return res.status(400).send("Subject is Required")
  }
  if (!number) {
    return res.status(400).send("Number is Required")
  }
  if (!message) {
    return res.status(400).send("Message is Required")
  }

  let contact;
  try {
    contact = await Contact.create({
      name, email, subject, number, message
    });
  } catch (error) {
    console.error("Contact save error:", error);
    return res.status(500).json({ status: "error", message: "Could not submit. Please try again." });
  }

  const mailOptions = {
    from: EMAIL_FROM,
    replyTo: "noreply@elonatech.com.ng",
    to: email,
    bcc: ["contact@elonatech.com.ng"],
    subject: `New Message — ${subject}`,
    html: `<!DOCTYPE html>
        <html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" lang="en">
        <head>
          <title>New Contact Message</title>
          <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch><o:AllowPNG/></o:OfficeDocumentSettings></xml><![endif]-->
          <!--[if !mso]><!-->
          <link href="https://fonts.googleapis.com/css2?family=Oswald:wght@400;600;700&family=Oxygen:wght@300;400;700&display=swap" rel="stylesheet" type="text/css">
          <!--<![endif]-->
          <style>
            * { box-sizing: border-box; }
            body { margin: 0; padding: 0; }
            a[x-apple-data-detectors] { color: inherit !important; text-decoration: inherit !important; }
            #MessageViewBody a { color: inherit; text-decoration: none; }
            p { line-height: inherit; }
            .image_block img+div { display: none; }
            @media (max-width: 640px) {
              .row-content { width: 100% !important; }
              .stack .column { width: 100%; display: block; }
              .field-row td { display: block !important; width: 100% !important; }
            }
          </style>
        </head>
        <body style="background-color:#e8ecf0;margin:0;padding:0;-webkit-text-size-adjust:none;text-size-adjust:none;">
          <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
            style="mso-table-lspace:0pt;mso-table-rspace:0pt;background-color:#e8ecf0;">
            <tbody><tr><td style="padding:24px 0;">
              <!-- HEADER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;border-radius:8px 8px 0 0;overflow:hidden;background-color:#1a3a6b;">
                <tbody><tr>
                  <td style="padding:28px 40px;text-align:center;">
                    <img src="https://elonatech.com.ng/static/media/elonatech.c6083e7d06b4cbab7d90.png"
                      width="180" height="auto" alt="Elonatech" style="display:block;margin:0 auto 16px;height:auto;border:0;">
                    <div style="display:inline-block;background-color:#f0a500;border-radius:4px;padding:4px 14px;margin-bottom:12px;">
                      <span style="font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;">Contact Us</span>
                    </div>
                    <h1 style="margin:0;color:#ffffff;font-family:Oswald,sans-serif;font-size:28px;font-weight:700;line-height:1.2;">New Contact Message</h1>
                    <p style="margin:8px 0 0;color:#a8c4e8;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;">Submitted on ${new Date().toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- SUMMARY BAND -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#f0a500;">
                <tbody><tr>
                  <td style="padding:14px 40px;text-align:center;">
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:15px;font-weight:700;color:#1a3a6b;">${name} &mdash; ${subject}</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- BODY CARD -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#ffffff;">
                <tbody><tr><td style="padding:32px 40px;">
                  <p style="margin:0 0 20px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Message Details</p>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Full Name</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${name}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Email Address</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;"><a href="mailto:${email}" style="color:#1a3a6b;text-decoration:none;">${email}</a></p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Subject</p>
                        <p style="margin:0;"><span style="display:inline-block;background-color:#e8f0fc;color:#1a3a6b;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;font-weight:600;padding:4px 10px;border-radius:20px;">${subject}</span></p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Phone Number</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${number}</p></td>
                    </tr></tbody>
                  </table><p style="margin:20px 0 10px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Message</p>
                  <div style="background-color:#f7f9fc;border-left:4px solid #1a3a6b;border-radius:0 6px 6px 0;padding:18px 20px;">
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#333333;line-height:1.8;">${message}</p>
                  </div>
                </td></tr></tbody>
              </table>
              <!-- FOOTER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#11253d;border-radius:0 0 8px 8px;overflow:hidden;">
                <tbody><tr>
                  <td style="padding:24px 40px;text-align:center;">
                    <table border="0" cellpadding="0" cellspacing="0" role="presentation" align="center"
                      style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin:0 auto 16px;">
                      <tbody><tr>
                        <td style="padding:0 4px;"><a href="https://www.facebook.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/facebook@2x.png" width="28" height="28" alt="Facebook" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.instagram.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/instagram@2x.png" width="28" height="28" alt="Instagram" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.threads.com/@elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/threads@2x.png" width="28" height="28" alt="Threads" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.tiktok.com/@.elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/tiktok@2x.png" width="28" height="28" alt="TikTok" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.twitter.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/twitter@2x.png" width="28" height="28" alt="Twitter" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.linkedin.com/company/elonatech/" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/linkedin@2x.png" width="28" height="28" alt="LinkedIn" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.youtube.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/youtube@2x.png" width="28" height="28" alt="YouTube" style="display:block;border:0;"></a></td>
                      </tr></tbody>
                    </table>
                    <p style="margin:0 0 4px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:12px;font-weight:700;color:#ffffff;">
                      Elonatech Nigeria Limited &copy; ${new Date().getFullYear()} &mdash; All rights reserved
                    </p>
                    <p style="margin:0 0 8px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      You can view our <a href="http://www.elonatech.com.ng/policy" target="_blank" rel="noopener" style="color:#56B500;text-decoration:underline;">Privacy Policy</a>.
                    </p>
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      This email was sent to <a href="mailto:${email}" style="color:#7a9cc4;text-decoration:underline;">${email}</a>
                    </p>
                  </td>
                </tr></tbody>
              </table>
            </td></tr></tbody>
          </table>
        </body>
        </html>`
  }

  try {
    await transporter.sendMail(mailOptions);
    contact.emailSent = true;
    await contact.save();
  } catch (error) {
    console.error("Contact email error:", error);
  }
  return res.json({ status: "success", message: "Request sent successfully" });
}

const reasonContactEmail = async (req, res) => {

  const { name, email, subject, number, message } = req.body;


  if (!name) {
    return res.status(400).send("Name is Required")
  }
  if (!email) {
    return res.status(400).send("Email is Required")
  }
  if (!EMAIL_REGEX.test(email)) {
    return res.status(400).send("Please enter a valid email address")
  }

  if (!subject) {
    return res.status(400).send("Subject is Required")
  }
  if (!number) {
    return res.status(400).send("Number is Required")
  }
  if (!message) {
    return res.status(400).send("Message is Required")
  }

  let contact;
  try {
    contact = await Contact.create({
      name, email, subject, number, message
    });
  } catch (error) {
    console.error("Contact save error:", error);
    return res.status(500).json({ status: "error", message: "Could not submit. Please try again." });
  }

  const mailOptions = {
    from: EMAIL_FROM,
    replyTo: "noreply@elonatech.com.ng",
    to: email,
    bcc: ["contact@elonatech.com.ng"],
    subject: `New Enquiry — ${subject}`,
    html: `<!DOCTYPE html>
        <html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" lang="en">
        <head>
          <title>New Enquiry</title>
          <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch><o:AllowPNG/></o:OfficeDocumentSettings></xml><![endif]-->
          <!--[if !mso]><!-->
          <link href="https://fonts.googleapis.com/css2?family=Oswald:wght@400;600;700&family=Oxygen:wght@300;400;700&display=swap" rel="stylesheet" type="text/css">
          <!--<![endif]-->
          <style>
            * { box-sizing: border-box; }
            body { margin: 0; padding: 0; }
            a[x-apple-data-detectors] { color: inherit !important; text-decoration: inherit !important; }
            #MessageViewBody a { color: inherit; text-decoration: none; }
            p { line-height: inherit; }
            .image_block img+div { display: none; }
            @media (max-width: 640px) {
              .row-content { width: 100% !important; }
              .stack .column { width: 100%; display: block; }
              .field-row td { display: block !important; width: 100% !important; }
            }
          </style>
        </head>
        <body style="background-color:#e8ecf0;margin:0;padding:0;-webkit-text-size-adjust:none;text-size-adjust:none;">
          <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
            style="mso-table-lspace:0pt;mso-table-rspace:0pt;background-color:#e8ecf0;">
            <tbody><tr><td style="padding:24px 0;">
              <!-- HEADER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;border-radius:8px 8px 0 0;overflow:hidden;background-color:#1a3a6b;">
                <tbody><tr>
                  <td style="padding:28px 40px;text-align:center;">
                    <img src="https://elonatech.com.ng/static/media/elonatech.c6083e7d06b4cbab7d90.png"
                      width="180" height="auto" alt="Elonatech" style="display:block;margin:0 auto 16px;height:auto;border:0;">
                    <div style="display:inline-block;background-color:#f0a500;border-radius:4px;padding:4px 14px;margin-bottom:12px;">
                      <span style="font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;">Get In Touch</span>
                    </div>
                    <h1 style="margin:0;color:#ffffff;font-family:Oswald,sans-serif;font-size:28px;font-weight:700;line-height:1.2;">New Enquiry</h1>
                    <p style="margin:8px 0 0;color:#a8c4e8;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;">Submitted on ${new Date().toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- SUMMARY BAND -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#f0a500;">
                <tbody><tr>
                  <td style="padding:14px 40px;text-align:center;">
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:15px;font-weight:700;color:#1a3a6b;">${name} &mdash; ${subject}</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- BODY CARD -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#ffffff;">
                <tbody><tr><td style="padding:32px 40px;">
                  <p style="margin:0 0 20px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Message Details</p>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Full Name</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${name}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Email Address</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;"><a href="mailto:${email}" style="color:#1a3a6b;text-decoration:none;">${email}</a></p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Subject</p>
                        <p style="margin:0;"><span style="display:inline-block;background-color:#e8f0fc;color:#1a3a6b;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;font-weight:600;padding:4px 10px;border-radius:20px;">${subject}</span></p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Phone Number</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${number}</p></td>
                    </tr></tbody>
                  </table><p style="margin:20px 0 10px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Message</p>
                  <div style="background-color:#f7f9fc;border-left:4px solid #1a3a6b;border-radius:0 6px 6px 0;padding:18px 20px;">
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#333333;line-height:1.8;">${message}</p>
                  </div>
                </td></tr></tbody>
              </table>
              <!-- FOOTER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#11253d;border-radius:0 0 8px 8px;overflow:hidden;">
                <tbody><tr>
                  <td style="padding:24px 40px;text-align:center;">
                    <table border="0" cellpadding="0" cellspacing="0" role="presentation" align="center"
                      style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin:0 auto 16px;">
                      <tbody><tr>
                        <td style="padding:0 4px;"><a href="https://www.facebook.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/facebook@2x.png" width="28" height="28" alt="Facebook" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.instagram.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/instagram@2x.png" width="28" height="28" alt="Instagram" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.threads.com/@elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/threads@2x.png" width="28" height="28" alt="Threads" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.tiktok.com/@.elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/tiktok@2x.png" width="28" height="28" alt="TikTok" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.twitter.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/twitter@2x.png" width="28" height="28" alt="Twitter" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.linkedin.com/company/elonatech/" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/linkedin@2x.png" width="28" height="28" alt="LinkedIn" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.youtube.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/youtube@2x.png" width="28" height="28" alt="YouTube" style="display:block;border:0;"></a></td>
                      </tr></tbody>
                    </table>
                    <p style="margin:0 0 4px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:12px;font-weight:700;color:#ffffff;">
                      Elonatech Nigeria Limited &copy; ${new Date().getFullYear()} &mdash; All rights reserved
                    </p>
                    <p style="margin:0 0 8px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      You can view our <a href="http://www.elonatech.com.ng/policy" target="_blank" rel="noopener" style="color:#56B500;text-decoration:underline;">Privacy Policy</a>.
                    </p>
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      This email was sent to <a href="mailto:${email}" style="color:#7a9cc4;text-decoration:underline;">${email}</a>
                    </p>
                  </td>
                </tr></tbody>
              </table>
            </td></tr></tbody>
          </table>
        </body>
        </html>`
  }


  try {
    await transporter.sendMail(mailOptions);
    contact.emailSent = true;
    await contact.save();
  } catch (error) {
    console.error("Contact email error:", error);
  }
  return res.json({ status: "success", message: "Request sent successfully" });
}

const checkoutEmail = async (req, res) => {

  const { firstname, lastname, company, email, number, address, state, postal, notes, itemsOrdered, cartTotal, dateNow } = req.body;

  if (!firstname) {
    return res.status(400).send("Firstname is Required")
  }

  if (!lastname) {
    return res.status(400).send("Lastname is Required")
  }
  if (!company) {
    return res.status(400).send("Company is Required")
  }

  if (!email) {
    return res.status(400).send("Email is Required")
  }
  if (!EMAIL_REGEX.test(email)) {
    return res.status(400).send("Please enter a valid email address")
  }
  if (!number) {
    return res.status(400).send("Number is Required")
  }
  if (!address) {
    return res.status(400).send("Address is Required")
  }
  if (!state) {
    return res.status(400).send("State is Required")
  }
  if (!postal) {
    return res.status(400).send("Postal is Required")
  }
  if (!notes) {
    return res.status(400).send("Notes is Required")
  }
  if (!Array.isArray(itemsOrdered) || itemsOrdered.length === 0) {
    return res.status(400).json({ message: "Cart items are required" });
  }

  // Persist the order FIRST so a failed notification email never loses it —
  // the admin dashboard becomes the source of truth, email is just a notice.
  let order;
  try {
    order = await Order.create({
      firstname, lastname, company, email, number, address, state, postal, notes,
      items: itemsOrdered,
      cartTotal,
    });

    try {
      await Notification.create({
        type: "NEW_ORDER",
        message: `${firstname} ${lastname} placed an order worth ₦${cartTotal}`,
        link: `/dashboard/orders?id=${order._id}`,
        relatedId: order._id,
      });
    } catch (notifyError) {
      console.error("Notification create error:", notifyError);
    }
  } catch (error) {
    console.error("Checkout save error:", error);
    return res.status(500).json({
      status: "error",
      message: "Could not place your order. Please try again.",
    });
  }

  try {

    const mailOptions = {
      from: EMAIL_FROM,
      replyTo: "noreply@elonatech.com.ng",
      to: email,
      bcc: ["billing@elonatech.com.ng"],
      subject: `Order Confirmation — ${firstname} ${lastname}`,
      html: `<!DOCTYPE html>
        <html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" lang="en">
        <head>
          <title>Order Confirmation</title>
          <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch><o:AllowPNG/></o:OfficeDocumentSettings></xml><![endif]-->
          <!--[if !mso]><!-->
          <link href="https://fonts.googleapis.com/css2?family=Oswald:wght@400;600;700&family=Oxygen:wght@300;400;700&display=swap" rel="stylesheet" type="text/css">
          <!--<![endif]-->
          <style>
            * { box-sizing: border-box; }
            body { margin: 0; padding: 0; }
            a[x-apple-data-detectors] { color: inherit !important; text-decoration: inherit !important; }
            #MessageViewBody a { color: inherit; text-decoration: none; }
            p { line-height: inherit; }
            .image_block img+div { display: none; }
            @media (max-width: 640px) {
              .row-content { width: 100% !important; }
              .stack .column { width: 100%; display: block; }
              .field-row td { display: block !important; width: 100% !important; }
            }
          </style>
        </head>
        <body style="background-color:#e8ecf0;margin:0;padding:0;-webkit-text-size-adjust:none;text-size-adjust:none;">
          <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
            style="mso-table-lspace:0pt;mso-table-rspace:0pt;background-color:#e8ecf0;">
            <tbody><tr><td style="padding:24px 0;">
              <!-- HEADER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;border-radius:8px 8px 0 0;overflow:hidden;background-color:#1a3a6b;">
                <tbody><tr>
                  <td style="padding:28px 40px;text-align:center;">
                    <img src="https://elonatech.com.ng/static/media/elonatech.c6083e7d06b4cbab7d90.png"
                      width="180" height="auto" alt="Elonatech" style="display:block;margin:0 auto 16px;height:auto;border:0;">
                    <div style="display:inline-block;background-color:#f0a500;border-radius:4px;padding:4px 14px;margin-bottom:12px;">
                      <span style="font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;">Order Confirmation</span>
                    </div>
                    <h1 style="margin:0;color:#ffffff;font-family:Oswald,sans-serif;font-size:28px;font-weight:700;line-height:1.2;">Order Confirmation</h1>
                    <p style="margin:8px 0 0;color:#a8c4e8;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;">Thank you for your order — we will be in touch shortly</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- SUMMARY BAND -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#f0a500;">
                <tbody><tr>
                  <td style="padding:14px 40px;text-align:center;">
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:15px;font-weight:700;color:#1a3a6b;">${firstname} ${lastname} &mdash; &#8358;${cartTotal}</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- BODY CARD -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#ffffff;">
                <tbody><tr><td style="padding:32px 40px;">
                  <p style="margin:0 0 20px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Customer Details</p>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">First Name</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${firstname}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Last Name</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${lastname}</p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Email Address</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;"><a href="mailto:${email}" style="color:#1a3a6b;text-decoration:none;">${email}</a></p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Phone Number</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${number}</p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Company</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${company}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">State</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${state}</p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Postal Code</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${postal}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Delivery Address</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${address}</p></td>
                    </tr></tbody>
                  </table>
                  <p style="margin:20px 0 10px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Order Summary</p>
                  <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="mso-table-lspace:0pt;mso-table-rspace:0pt;border-collapse:collapse;">
                    <thead>
                      <tr style="background-color:#1a3a6b;">
                        <th style="padding:10px 12px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;font-weight:700;color:#ffffff;text-align:left;text-transform:uppercase;letter-spacing:1px;">Item</th>
                        <th style="padding:10px 12px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;font-weight:700;color:#ffffff;text-align:center;">Qty</th>
                        <th style="padding:10px 12px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;font-weight:700;color:#ffffff;text-align:right;">Price</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${itemsOrdered && itemsOrdered.map(item => `<tr style="border-bottom:1px solid #eeeeee;"><td style="padding:10px 12px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;color:#222222;">${item.name}</td><td style="padding:10px 12px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;color:#555555;text-align:center;">${item.quantity}</td><td style="padding:10px 12px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;color:#222222;text-align:right;">&#8358;${item.price}</td></tr>`).join('')}
                    </tbody>
                    <tfoot>
                      <tr style="background-color:#f7f9fc;">
                        <td colspan="2" style="padding:12px;font-family:Oswald,sans-serif;font-size:14px;font-weight:700;color:#1a3a6b;text-transform:uppercase;">Total</td>
                        <td style="padding:12px;font-family:Oswald,sans-serif;font-size:16px;font-weight:700;color:#1a3a6b;text-align:right;">&#8358;${cartTotal}</td>
                      </tr>
                    </tfoot>
                  </table>
                  ${notes ? `<div style="margin-top:20px;">` + `<p style="margin:20px 0 10px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Order Notes</p>
                  <div style="background-color:#f7f9fc;border-left:4px solid #1a3a6b;border-radius:0 6px 6px 0;padding:18px 20px;">
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#333333;line-height:1.8;">${notes}</p>
                  </div>` + `</div>` : ''}
                  <p style="margin:16px 0 0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:12px;color:#888888;font-style:italic;">Order placed on ${dateNow}</p>
                </td></tr></tbody>
              </table>
              <!-- FOOTER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#11253d;border-radius:0 0 8px 8px;overflow:hidden;">
                <tbody><tr>
                  <td style="padding:24px 40px;text-align:center;">
                    <table border="0" cellpadding="0" cellspacing="0" role="presentation" align="center"
                      style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin:0 auto 16px;">
                      <tbody><tr>
                        <td style="padding:0 4px;"><a href="https://www.facebook.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/facebook@2x.png" width="28" height="28" alt="Facebook" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.instagram.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/instagram@2x.png" width="28" height="28" alt="Instagram" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.threads.com/@elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/threads@2x.png" width="28" height="28" alt="Threads" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.tiktok.com/@.elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/tiktok@2x.png" width="28" height="28" alt="TikTok" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.twitter.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/twitter@2x.png" width="28" height="28" alt="Twitter" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.linkedin.com/company/elonatech/" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/linkedin@2x.png" width="28" height="28" alt="LinkedIn" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.youtube.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/youtube@2x.png" width="28" height="28" alt="YouTube" style="display:block;border:0;"></a></td>
                      </tr></tbody>
                    </table>
                    <p style="margin:0 0 4px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:12px;font-weight:700;color:#ffffff;">
                      Elonatech Nigeria Limited &copy; ${new Date().getFullYear()} &mdash; All rights reserved
                    </p>
                    <p style="margin:0 0 8px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      You can view our <a href="http://www.elonatech.com.ng/policy" target="_blank" rel="noopener" style="color:#56B500;text-decoration:underline;">Privacy Policy</a>.
                    </p>
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      This email was sent to <a href="mailto:${email}" style="color:#7a9cc4;text-decoration:underline;">${email}</a>
                    </p>
                  </td>
                </tr></tbody>
              </table>
            </td></tr></tbody>
          </table>
        </body>
        </html>`
    }

    await transporter.sendMail(mailOptions);
    order.emailSent = true;
    await order.save();
    console.log("Email sent successfully");
  } catch (error) {
    // The order is already safely saved — a failed email is not a failed order.
    // Log it so admins can follow up; the dashboard still shows the order.
    console.error("Checkout email error:", error);
  }

  return res.json({
    status: "success",
    message: "Order placed successfully"
  });

}

const retainerEmail = async (req, res) => {

  const { fullname, company, email, number, service, contract, frequency, days, state, address } = req.body;
  console.log('req-body', req.body);

  if (!fullname) {
    return res.status(400).send("Fullname is Required")
  }
  if (!company) {
    return res.status(400).send("Company Name is Required")
  }

  if (!email) {
    return res.status(400).send("Email is Required")
  }
  if (!EMAIL_REGEX.test(email)) {
    return res.status(400).send("Please enter a valid email address")
  }
  if (!number) {
    return res.status(400).send("Phone Number is Required")
  }

  if (!service) {
    return res.status(400).send("Retainer Services Required")
  }

  if (!contract) {
    return res.status(400).send("Contract Renewable is Required")
  }

  if (!state) {
    return res.status(400).send("State is Required")
  }

  if (!address) {
    return res.status(400).send("Address is Required")
  }

  let record;
  try {
    record = await Retainership.create({
      fullname, company, email, number, service, contract, frequency, days, state, address
    });
  } catch (error) {
    console.error("Retainership save error:", error);
    return res.status(500).json({ status: "error", message: "Could not submit. Please try again." });
  }

  const mailOptions = {
    from: EMAIL_FROM,
    replyTo: "noreply@elonatech.com.ng",
    to: email,
    bcc: ["info@elonatech.com.ng"],
    subject: `Retainership Request — ${fullname}`,
    html: `<!DOCTYPE html>
        <html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" lang="en">
        <head>
          <title>Retainership Request</title>
          <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch><o:AllowPNG/></o:OfficeDocumentSettings></xml><![endif]-->
          <!--[if !mso]><!-->
          <link href="https://fonts.googleapis.com/css2?family=Oswald:wght@400;600;700&family=Oxygen:wght@300;400;700&display=swap" rel="stylesheet" type="text/css">
          <!--<![endif]-->
          <style>
            * { box-sizing: border-box; }
            body { margin: 0; padding: 0; }
            a[x-apple-data-detectors] { color: inherit !important; text-decoration: inherit !important; }
            #MessageViewBody a { color: inherit; text-decoration: none; }
            p { line-height: inherit; }
            .image_block img+div { display: none; }
            @media (max-width: 640px) {
              .row-content { width: 100% !important; }
              .stack .column { width: 100%; display: block; }
              .field-row td { display: block !important; width: 100% !important; }
            }
          </style>
        </head>
        <body style="background-color:#e8ecf0;margin:0;padding:0;-webkit-text-size-adjust:none;text-size-adjust:none;">
          <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
            style="mso-table-lspace:0pt;mso-table-rspace:0pt;background-color:#e8ecf0;">
            <tbody><tr><td style="padding:24px 0;">
              <!-- HEADER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;border-radius:8px 8px 0 0;overflow:hidden;background-color:#1a3a6b;">
                <tbody><tr>
                  <td style="padding:28px 40px;text-align:center;">
                    <img src="https://elonatech.com.ng/static/media/elonatech.c6083e7d06b4cbab7d90.png"
                      width="180" height="auto" alt="Elonatech" style="display:block;margin:0 auto 16px;height:auto;border:0;">
                    <div style="display:inline-block;background-color:#f0a500;border-radius:4px;padding:4px 14px;margin-bottom:12px;">
                      <span style="font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;">Retainership</span>
                    </div>
                    <h1 style="margin:0;color:#ffffff;font-family:Oswald,sans-serif;font-size:28px;font-weight:700;line-height:1.2;">Retainership Request</h1>
                    <p style="margin:8px 0 0;color:#a8c4e8;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;">Submitted on ${new Date().toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- SUMMARY BAND -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#f0a500;">
                <tbody><tr>
                  <td style="padding:14px 40px;text-align:center;">
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:15px;font-weight:700;color:#1a3a6b;">${fullname} &mdash; ${company}</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- BODY CARD -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#ffffff;">
                <tbody><tr><td style="padding:32px 40px;">
                  <p style="margin:0 0 20px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Client Details</p>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Full Name</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${fullname}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Company</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${company}</p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Email Address</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;"><a href="mailto:${email}" style="color:#1a3a6b;text-decoration:none;">${email}</a></p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Phone Number</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${number}</p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">State</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${state}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Address</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${address}</p></td>
                    </tr></tbody>
                  </table><p style="margin:0 0 20px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Retainer Details</p>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Service</p>
                        <p style="margin:0;"><span style="display:inline-block;background-color:#e8f0fc;color:#1a3a6b;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;font-weight:600;padding:4px 10px;border-radius:20px;">${service}</span></p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Contract Duration</p>
                        <p style="margin:0;"><span style="display:inline-block;background-color:#e8f0fc;color:#1a3a6b;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;font-weight:600;padding:4px 10px;border-radius:20px;">${contract}</span></p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Service Frequency</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${frequency}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Preferred Days</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${days}</p></td>
                    </tr></tbody>
                  </table>
                </td></tr></tbody>
              </table>
              <!-- FOOTER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#11253d;border-radius:0 0 8px 8px;overflow:hidden;">
                <tbody><tr>
                  <td style="padding:24px 40px;text-align:center;">
                    <table border="0" cellpadding="0" cellspacing="0" role="presentation" align="center"
                      style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin:0 auto 16px;">
                      <tbody><tr>
                        <td style="padding:0 4px;"><a href="https://www.facebook.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/facebook@2x.png" width="28" height="28" alt="Facebook" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.instagram.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/instagram@2x.png" width="28" height="28" alt="Instagram" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.threads.com/@elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/threads@2x.png" width="28" height="28" alt="Threads" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.tiktok.com/@.elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/tiktok@2x.png" width="28" height="28" alt="TikTok" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.twitter.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/twitter@2x.png" width="28" height="28" alt="Twitter" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.linkedin.com/company/elonatech/" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/linkedin@2x.png" width="28" height="28" alt="LinkedIn" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.youtube.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/youtube@2x.png" width="28" height="28" alt="YouTube" style="display:block;border:0;"></a></td>
                      </tr></tbody>
                    </table>
                    <p style="margin:0 0 4px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:12px;font-weight:700;color:#ffffff;">
                      Elonatech Nigeria Limited &copy; ${new Date().getFullYear()} &mdash; All rights reserved
                    </p>
                    <p style="margin:0 0 8px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      You can view our <a href="http://www.elonatech.com.ng/policy" target="_blank" rel="noopener" style="color:#56B500;text-decoration:underline;">Privacy Policy</a>.
                    </p>
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      This email was sent to <a href="mailto:${email}" style="color:#7a9cc4;text-decoration:underline;">${email}</a>
                    </p>
                  </td>
                </tr></tbody>
              </table>
            </td></tr></tbody>
          </table>
        </body>
        </html>`
  };

  try {
    await transporter.sendMail(mailOptions);
    record.emailSent = true;
    await record.save();
  } catch (error) {
    console.error("Retainership email error:", error);
  }
  return res.json({ status: "success", message: "Request sent successfully" });
}

const sessionEmail = async (req, res) => {

  const { name, email, phone, online, meet, address, discuss, date, hour, minute, gmt } = req.body;
  console.log('Received body:', req.body);

  if (!name) {
    return res.status(400).send("Name is Required")
  }

  if (!email) {
    return res.status(400).send("Email is Required")
  }
  if (!EMAIL_REGEX.test(email)) {
    return res.status(400).send("Please enter a valid email address")
  }

  if (!phone) {
    return res.status(400).send("Phone is Required")
  }

  if (!discuss) {
    return res.status(400).send("Meeting Brief is Required")
  }

  if (!date) {
    return res.status(400).send("Date is Required")
  }

  if (!hour) {
    return res.status(400).send("Hour Brief is Required")
  }

  if (!minute) {
    return res.status(400).send("Minute Brief is Required")
  }

  if (!gmt) {
    return res.status(400).send("Gmt Brief is Required")
  }

  try {
    const mailOptions = {
      from: EMAIL_FROM,
      replyTo: 'noreply@elonatech.com.ng',
      to: email,
      bcc: ["info@elonatech.com.ng"],
      subject: `Session Booking — ${name}`,
      html: `<!DOCTYPE html>
        <html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" lang="en">
        <head>
          <title>Session Booking</title>
          <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch><o:AllowPNG/></o:OfficeDocumentSettings></xml><![endif]-->
          <!--[if !mso]><!-->
          <link href="https://fonts.googleapis.com/css2?family=Oswald:wght@400;600;700&family=Oxygen:wght@300;400;700&display=swap" rel="stylesheet" type="text/css">
          <!--<![endif]-->
          <style>
            * { box-sizing: border-box; }
            body { margin: 0; padding: 0; }
            a[x-apple-data-detectors] { color: inherit !important; text-decoration: inherit !important; }
            #MessageViewBody a { color: inherit; text-decoration: none; }
            p { line-height: inherit; }
            .image_block img+div { display: none; }
            @media (max-width: 640px) {
              .row-content { width: 100% !important; }
              .stack .column { width: 100%; display: block; }
              .field-row td { display: block !important; width: 100% !important; }
            }
          </style>
        </head>
        <body style="background-color:#e8ecf0;margin:0;padding:0;-webkit-text-size-adjust:none;text-size-adjust:none;">
          <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
            style="mso-table-lspace:0pt;mso-table-rspace:0pt;background-color:#e8ecf0;">
            <tbody><tr><td style="padding:24px 0;">
              <!-- HEADER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;border-radius:8px 8px 0 0;overflow:hidden;background-color:#1a3a6b;">
                <tbody><tr>
                  <td style="padding:28px 40px;text-align:center;">
                    <img src="https://elonatech.com.ng/static/media/elonatech.c6083e7d06b4cbab7d90.png"
                      width="180" height="auto" alt="Elonatech" style="display:block;margin:0 auto 16px;height:auto;border:0;">
                    <div style="display:inline-block;background-color:#f0a500;border-radius:4px;padding:4px 14px;margin-bottom:12px;">
                      <span style="font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;">Book a Session</span>
                    </div>
                    <h1 style="margin:0;color:#ffffff;font-family:Oswald,sans-serif;font-size:28px;font-weight:700;line-height:1.2;">Session Booking</h1>
                    <p style="margin:8px 0 0;color:#a8c4e8;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;">Submitted on ${new Date().toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- SUMMARY BAND -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#f0a500;">
                <tbody><tr>
                  <td style="padding:14px 40px;text-align:center;">
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:15px;font-weight:700;color:#1a3a6b;">${name} &mdash; ${date} at ${hour}:${minute}</p>
                  </td>
                </tr></tbody>
              </table>
              <!-- BODY CARD -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#ffffff;">
                <tbody><tr><td style="padding:32px 40px;">
                  <p style="margin:0 0 20px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">Booking Details</p>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Full Name</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${name}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Email Address</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;"><a href="mailto:${email}" style="color:#1a3a6b;text-decoration:none;">${email}</a></p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Phone Number</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${phone}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Meeting Format</p>
                        <p style="margin:0;"><span style="display:inline-block;background-color:#e8f0fc;color:#1a3a6b;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:13px;font-weight:600;padding:4px 10px;border-radius:20px;">${online ? "Virtual" : "In-Person"}</span></p></td>
                    </tr></tbody>
                  </table>
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Preferred Date</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${date}</p></td>
                      <td width="50%" style="padding:12px 0 12px 12px;vertical-align:top;border-bottom:1px solid #eeeeee;border-left:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Preferred Time</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${hour}:${minute} ${gmt}</p></td>
                    </tr></tbody>
                  </table>
                  <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin-bottom:4px;">
                    <tbody><tr>
                      <td style="padding:12px 0;vertical-align:top;border-bottom:1px solid #eeeeee;"><p style="margin:0 0 3px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:10px;font-weight:700;color:#1a3a6b;text-transform:uppercase;letter-spacing:1px;">Meeting Address / Link</p>
                        <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#222222;">${address || meet || "N/A"}</p></td>
                    </tr></tbody>
                  </table><p style="margin:20px 0 10px;font-family:Oswald,sans-serif;font-size:13px;font-weight:600;color:#1a3a6b;text-transform:uppercase;letter-spacing:1.5px;border-bottom:2px solid #1a3a6b;padding-bottom:8px;">What to Discuss</p>
                  <div style="background-color:#f7f9fc;border-left:4px solid #1a3a6b;border-radius:0 6px 6px 0;padding:18px 20px;">
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:14px;color:#333333;line-height:1.8;">${discuss}</p>
                  </div>
                </td></tr></tbody>
              </table>
              <!-- FOOTER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt;mso-table-rspace:0pt;width:620px;max-width:100%;margin:0 auto;background-color:#11253d;border-radius:0 0 8px 8px;overflow:hidden;">
                <tbody><tr>
                  <td style="padding:24px 40px;text-align:center;">
                    <table border="0" cellpadding="0" cellspacing="0" role="presentation" align="center"
                      style="mso-table-lspace:0pt;mso-table-rspace:0pt;margin:0 auto 16px;">
                      <tbody><tr>
                        <td style="padding:0 4px;"><a href="https://www.facebook.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/facebook@2x.png" width="28" height="28" alt="Facebook" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.instagram.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/instagram@2x.png" width="28" height="28" alt="Instagram" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.threads.com/@elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/threads@2x.png" width="28" height="28" alt="Threads" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.tiktok.com/@.elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/tiktok@2x.png" width="28" height="28" alt="TikTok" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.twitter.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/twitter@2x.png" width="28" height="28" alt="Twitter" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.linkedin.com/company/elonatech/" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/linkedin@2x.png" width="28" height="28" alt="LinkedIn" style="display:block;border:0;"></a></td>
                        <td style="padding:0 4px;"><a href="https://www.youtube.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/youtube@2x.png" width="28" height="28" alt="YouTube" style="display:block;border:0;"></a></td>
                      </tr></tbody>
                    </table>
                    <p style="margin:0 0 4px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:12px;font-weight:700;color:#ffffff;">
                      Elonatech Nigeria Limited &copy; ${new Date().getFullYear()} &mdash; All rights reserved
                    </p>
                    <p style="margin:0 0 8px;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      You can view our <a href="http://www.elonatech.com.ng/policy" target="_blank" rel="noopener" style="color:#56B500;text-decoration:underline;">Privacy Policy</a>.
                    </p>
                    <p style="margin:0;font-family:Oxygen,Trebuchet MS,sans-serif;font-size:11px;color:#7a9cc4;">
                      This email was sent to <a href="mailto:${email}" style="color:#7a9cc4;text-decoration:underline;">${email}</a>
                    </p>
                  </td>
                </tr></tbody>
              </table>
            </td></tr></tbody>
          </table>
        </body>
        </html>`
    }
    try {
      await transporter.sendMail(mailOptions);
      console.log("Email sent successfully");
      return res.json({ status: "success", message: "Session booked successfully" });
    } catch (error) {
      console.error("Error sending email:", error);
      return res.status(500).json({ status: "error", message: "Failed to send email" });
    }

  } catch (error) {
    console.error("Email sending error:", error);
    return res.status(500).json({
      status: "error",
      message: "Failed to send email"
    });
  }

}


const escapeConfirmationText = (value) => String(value || "").replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[c]));

const sendEtmpdpConfirmation = async ({ email, fullName, program, specialization, attendanceAvailability }) => {
  try {
    const details = '<p>Specialization: ' + escapeConfirmationText(specialization) + '</p>' +
      '<p>ETMPDP is primarily on-site. Practical activities and assessments may require physical attendance.</p>' +
      (attendanceAvailability === "Constraints" ?
        '<p>Your attendance constraints have been recorded for review. Hybrid or Remote participation requires approval and depends on your specialization’s practical requirements.</p>' : '');
    const html = buildEtmpdpConfirmationEmail({
      fullName: escapeConfirmationText(fullName), programLabel: program + " Programme"
    }).replace('<p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#333333;">', details + '<p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#333333;">');
    await transporter.sendMail({
      from: EMAIL_FROM, to: email, subject: "We received your " + program + " application", html
    });
  } catch (error) {
    console.error(program + " applicant confirmation failed:", error.message);
  }
};

const validateAttendance = (body) => {
  const clean = (v) => typeof v === "string" ? v.trim() : "";
  const attendanceAvailability = clean(body?.attendanceAvailability);
  if (!["Available", "Constraints"].includes(attendanceAvailability)) return null;
  if (attendanceAvailability === "Available") return { attendanceAvailability };
  const attendanceConstraints = clean(body.attendanceConstraints);
  const attendanceDays = clean(body.attendanceDays);
  const attendanceLocation = clean(body.attendanceLocation);
  if (!attendanceConstraints || attendanceConstraints.length > 1000 || !attendanceDays || attendanceDays.length > 200 || !attendanceLocation || attendanceLocation.length > 200) return null;
  return { attendanceAvailability, attendanceConstraints, attendanceDays, attendanceLocation };
};

const emptdpEmail = async (req, res) => {

  const attendance = validateAttendance(req.body);
  if (!attendance) return res.status(400).json({ message: "Please complete the attendance questions." });
  const { fullName, email, location, areaOfInterest, statement, phone, qualification, residentialInterest, graduateStatus } = req.body
  console.log('Received body: ', req.body)
  const residentialDisplay = (residentialInterest && residentialInterest.trim()) || "Not specified"

  if (!fullName) {
    return res.status(400).send("Full name is required")
  }
  if (!email) {
    return res.status(400).send("email is required")
  }
  if (!EMAIL_REGEX.test(email)) {
    return res.status(400).send("Please enter a valid email address")
  }
  if (!location) {
    return res.status(400).send("location is required")
  }
  if (!areaOfInterest) {
    return res.status(400).send("areaOfInterest is required")
  }
  if (!graduateStatus) {
    return res.status(400).send("graduateStatus is required")
  }
  if (!statement) {
    return res.status(400).send("statement is required")
  }
  if (!qualification) {
    return res.status(400).send("qualification is required")
  }
  if (!phone) {
    return res.status(400).send("phone is required")
  }

  if (req.fileValidationError) {
    return res.status(400).json({ message: "Invalid File Format. PDF File only" })
  }
  const file = req.file
  if (!file) {
    return res.status(400).json({ message: "No File Received" });
  }

  // Upload the CV to storage and persist the application FIRST, so a failed
  // notification email never loses the submission or its CV.
  let application;
  try {
    if (req.body.jobId !== undefined) return res.status(400).json({ message: "Please use the job application form." });
    const cv_url = await uploadBufferToCloudinary(file.buffer);
    application = await EtmpdpApplication.create({
      program: "Core",
      ...attendance,
      fullName, email, phone, location, qualification, statement, areaOfInterest, graduateStatus, 
      residentialInterest: (residentialInterest || "").trim(),
      cv_url,
    });
  } catch (error) {
    console.error("ETMPDP (Regular) save error:", error);
    return res.status(500).json({ status: "error", message: "Could not submit your application. Please try again." });
  }

  try {
    const mailOptions = {
      from: EMAIL_FROM,
      // replyTo: 'noreply@elonatech.com.ng',
      to: "etmpdp.mentorship@elonatech.com.ng",
      // bcc: ["recruitment@elonatech.com.ng"],
      subject: `New ETMPDP Core Application — ${fullName}`,
      html: `<!DOCTYPE html>
          <html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" lang="en">
          <head>
            <title>New ETMPDP Core Application</title>
            <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch><o:AllowPNG/></o:OfficeDocumentSettings></xml><![endif]-->
            <!--[if !mso]><!-->
            <link href="https://fonts.googleapis.com/css2?family=Oswald:wght@400;600;700&family=Oxygen:wght@300;400;700&display=swap" rel="stylesheet" type="text/css">
            <!--<![endif]-->
            <style>
              * { box-sizing: border-box; }
              body { margin: 0; padding: 0; }
              a[x-apple-data-detectors] { color: inherit !important; text-decoration: inherit !important; }
              #MessageViewBody a { color: inherit; text-decoration: none; }
              p { line-height: inherit; }
              .image_block img+div { display: none; }
              @media (max-width: 640px) {
                .row-content { width: 100% !important; }
                .stack .column { width: 100%; display: block; }
                .field-row td { display: block !important; width: 100% !important; }
              }
            </style>
          </head>
          <body style="background-color: #e8ecf0; margin: 0; padding: 0; -webkit-text-size-adjust: none; text-size-adjust: none;">
            <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
              style="mso-table-lspace:0pt; mso-table-rspace:0pt; background-color:#e8ecf0;">
              <tbody><tr><td style="padding: 24px 0;">
  
                <!-- HEADER -->
                <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                  style="mso-table-lspace:0pt; mso-table-rspace:0pt; width:620px; max-width:100%; margin:0 auto; border-radius:8px 8px 0 0; overflow:hidden; background-color:#11253d;">
                  <tbody><tr>
                    <td style="padding: 28px 40px; text-align:center;">
                      <img src="https://elonatech.com.ng/static/media/elonatech.c6083e7d06b4cbab7d90.png"
                        width="180" height="auto" alt="Elonatech" style="display:block; margin:0 auto 16px; height:auto; border:0;">
                      <div style="display:inline-block; background-color:#dc3545; border-radius:4px; padding:4px 14px; margin-bottom:12px;">
                        <span style="font-family: Oxygen, Trebuchet MS, sans-serif; font-size:11px; font-weight:700; color:#ffffff; text-transform:uppercase; letter-spacing:1.5px;">ETMPDP Core</span>
                      </div>
                      <h1 style="margin:0; color:#ffffff; font-family: Oswald, sans-serif; font-size:28px; font-weight:700; line-height:1.2;">
                        New ETMPDP Core Application
                      </h1>
                      <p style="margin:8px 0 0; color:#a8c4e8; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:13px;">
                        Submitted on ${new Date().toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
                      </p>
                    </td>
                  </tr></tbody>
                </table>
  
                <!-- APPLICANT SUMMARY BAND -->
                <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                  style="mso-table-lspace:0pt; mso-table-rspace:0pt; width:620px; max-width:100%; margin:0 auto; background-color:#dc3545;">
                  <tbody><tr>
                    <td style="padding: 14px 40px; text-align:center;">
                      <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:15px; font-weight:700; color:#ffffff;">
                        ${fullName}
                        <span style="font-weight:400; margin-left:8px;">&#8212; ${areaOfInterest}</span>
                      </p>
                    </td>
                  </tr></tbody>
                </table>
  
                <!-- BODY CARD -->
                <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                  style="mso-table-lspace:0pt; mso-table-rspace:0pt; width:620px; max-width:100%; margin:0 auto; background-color:#ffffff;">
                  <tbody>
  
                  <tr><td style="padding: 32px 40px 0;">
                    <p style="margin:0 0 20px; font-family: Oswald, sans-serif; font-size:13px; font-weight:600; color:#1a3a6b; text-transform:uppercase; letter-spacing:1.5px; border-bottom: 2px solid #1a3a6b; padding-bottom:8px;">
                      Applicant Details
                    </p>
  
                    <!-- Row: Full Name + Phone -->
                    <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                      style="mso-table-lspace:0pt; mso-table-rspace:0pt; margin-bottom:4px;">
                      <tbody><tr>
                        <td width="50%" style="padding: 12px 12px 12px 0; vertical-align:top; border-bottom:1px solid #eeeeee;">
                          <p style="margin:0 0 3px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#1a3a6b; text-transform:uppercase; letter-spacing:1px;">Full Name</p>
                          <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${fullName}</p>
                        </td>
                        <td width="50%" style="padding: 12px 0 12px 12px; vertical-align:top; border-bottom:1px solid #eeeeee; border-left:1px solid #eeeeee;">
                          <p style="margin:0 0 3px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#1a3a6b; text-transform:uppercase; letter-spacing:1px;">Phone Number</p>
                          <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${phone}</p>
                        </td>
                      </tr></tbody>
                    </table>
  
                    <!-- Row: Email + Location -->
                    <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                      style="mso-table-lspace:0pt; mso-table-rspace:0pt; margin-bottom:4px;">
                      <tbody><tr>
                        <td width="50%" style="padding: 12px 12px 12px 0; vertical-align:top; border-bottom:1px solid #eeeeee;">
                          <p style="margin:0 0 3px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#1a3a6b; text-transform:uppercase; letter-spacing:1px;">Email Address</p>
                          <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">
                            <a href="mailto:${email}" style="color:#1a3a6b; text-decoration:none;">${email}</a>
                          </p>
                        </td>
                        <td width="50%" style="padding: 12px 0 12px 12px; vertical-align:top; border-bottom:1px solid #eeeeee; border-left:1px solid #eeeeee;">
                          <p style="margin:0 0 3px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#1a3a6b; text-transform:uppercase; letter-spacing:1px;">Location</p>
                          <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${location}</p>
                        </td>
                      </tr></tbody>
                    </table>
  
                    <!-- Row: Area of Interest + Qualification -->
                    <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                      style="mso-table-lspace:0pt; mso-table-rspace:0pt; margin-bottom:4px;">
                      <tbody><tr>
                        <td width="50%" style="padding: 12px 12px 12px 0; vertical-align:top; border-bottom:1px solid #eeeeee;">
                          <p style="margin:0 0 3px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#1a3a6b; text-transform:uppercase; letter-spacing:1px;">Specialization</p>
                          <p style="margin:0;">
                            <span style="display:inline-block; background-color:#fdeef0; color:#11253d; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:13px; font-weight:600; padding:4px 10px; border-radius:20px;">${areaOfInterest}</span>
                          </p>
                        </td>
                        <td width="50%" style="padding: 12px 0 12px 12px; vertical-align:top; border-bottom:1px solid #eeeeee; border-left:1px solid #eeeeee;">
                          <p style="margin:0 0 3px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#1a3a6b; text-transform:uppercase; letter-spacing:1px;">Qualification</p>
                          <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${qualification}</p>
                        </td>
                      </tr></tbody>
                    </table>

                    <!-- Row: Residential Experience -->
                    <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                      style="mso-table-lspace:0pt; mso-table-rspace:0pt; margin-bottom:4px;">
                      <tbody><tr>
                        <td style="padding: 12px 0; vertical-align:top; border-bottom:1px solid #eeeeee;">
                          <p style="margin:0 0 3px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#1a3a6b; text-transform:uppercase; letter-spacing:1px;">Residential Experience</p>
                          <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${residentialDisplay}</p>
                        </td>
                      </tr></tbody>
                    </table>

                  </td></tr>

                  <!-- Personal Statement -->
                  <tr><td style="padding: 24px 40px 32px;">
                    <p style="margin:0 0 10px; font-family: Oswald, sans-serif; font-size:13px; font-weight:600; color:#1a3a6b; text-transform:uppercase; letter-spacing:1.5px; border-bottom: 2px solid #1a3a6b; padding-bottom:8px;">
                      Personal Statement
                    </p>
                    <div style="background-color:#f7f9fc; border-left:4px solid #1a3a6b; border-radius:0 6px 6px 0; padding:18px 20px;">
                      <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#333333; line-height:1.8;">${statement}</p>
                    </div>
                    <p style="margin:16px 0 0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:12px; color:#888888; font-style:italic;">
                      CV / Resume is attached to this email.
                    </p>
                  </td></tr>
  
                  </tbody>
                </table>
  
                <!-- FOOTER -->
                <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                  style="mso-table-lspace:0pt; mso-table-rspace:0pt; width:620px; max-width:100%; margin:0 auto; background-color:#11253d; border-radius:0 0 8px 8px; overflow:hidden;">
                  <tbody><tr>
                    <td style="padding: 24px 40px; text-align:center;">
                      <table border="0" cellpadding="0" cellspacing="0" role="presentation" align="center"
                        style="mso-table-lspace:0pt; mso-table-rspace:0pt; margin:0 auto 16px;">
                        <tbody><tr>
                          <td style="padding:0 4px;"><a href="https://www.facebook.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/facebook@2x.png" width="28" height="28" alt="Facebook" style="display:block; border:0;"></a></td>
                          <td style="padding:0 4px;"><a href="https://www.instagram.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/instagram@2x.png" width="28" height="28" alt="Instagram" style="display:block; border:0;"></a></td>
                          <td style="padding:0 4px;"><a href="https://www.threads.com/@elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/threads@2x.png" width="28" height="28" alt="Threads" style="display:block; border:0;"></a></td>
                          <td style="padding:0 4px;"><a href="https://www.tiktok.com/@.elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/tiktok@2x.png" width="28" height="28" alt="TikTok" style="display:block; border:0;"></a></td>
                          <td style="padding:0 4px;"><a href="https://www.twitter.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/twitter@2x.png" width="28" height="28" alt="Twitter" style="display:block; border:0;"></a></td>
                          <td style="padding:0 4px;"><a href="https://www.linkedin.com/company/elonatech/" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/linkedin@2x.png" width="28" height="28" alt="LinkedIn" style="display:block; border:0;"></a></td>
                          <td style="padding:0 4px;"><a href="https://www.youtube.com/elonatech" target="_blank"><img src="https://app-rsrc.getbee.io/public/resources/social-networks-icon-sets/circle-color/youtube@2x.png" width="28" height="28" alt="YouTube" style="display:block; border:0;"></a></td>
                        </tr></tbody>
                      </table>
                      <p style="margin:0 0 4px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:12px; font-weight:700; color:#ffffff;">
                        Elonatech Nigeria Limited &copy; ${new Date().getFullYear()} &mdash; All rights reserved
                      </p>
                      <p style="margin:0 0 8px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:11px; color:#7a9cc4;">
                        You can view our <a href="http://www.elonatech.com.ng/policy" target="_blank" rel="noopener" style="color:#56B500; text-decoration:underline;">Privacy Policy</a>.
                      </p>
                      <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:11px; color:#7a9cc4;">
                        This notification was generated by the Elonatech ETMPDP Core Application system.
                      </p>
                    </td>
                  </tr></tbody>
                </table>
  
              </td></tr></tbody>
            </table>
          </body>
          </html>`,
      attachments: file ? [{
        filename: file.originalname,
        content: file.buffer.toString('base64'),
        encoding: 'base64'
      }] : []
    }

    try {
      await transporter.sendMail(mailOptions);
      application.emailSent = true;
      await application.save();
      console.log("Email sent successfully");
    } catch (error) {
      // Application already saved — a failed email is not a failed submission.
      console.error("Error sending email:", error);
    }

    await sendEtmpdpConfirmation({ email, fullName, program: "ETMPDP Core", specialization: areaOfInterest, attendanceAvailability: attendance.attendanceAvailability });

    // Residential Experience — acknowledge interest only when the applicant opted in.
    if (wantsResidential(residentialInterest)) {
      await sendResidentialInterestEmail({ toEmail: email, fullName, program: "ETMPDP Core" });
    }

    return res.json({ status: "success", message: "Application submitted successfully" });
  } catch (error) {
    console.error("Email sending error:", error);
    return res.status(500).json({
      status: "error",
      message: "Failed to submit application"
    });
  }
};


const igniteEmail = async (req, res) => {

  try {
    const attendance = validateAttendance(req.body);
    if (!attendance) return res.status(400).json({ message: "Please complete the attendance questions." });
    const { fullName, email, location, specialization, programTrack, statement, phone, qualification, residentialInterest } = req.body
    console.log('Received body: ', req.body)
    const residentialDisplay = (residentialInterest && residentialInterest.trim()) || "Not specified"

    if (!fullName) {
      return res.status(400).send("Full name is required")
    }
    if (!email) {
      return res.status(400).send("email is required")
    }
    if (!EMAIL_REGEX.test(email)) {
      return res.status(400).send("Please enter a valid email address")
    }
    if (!location) {
      return res.status(400).send("location is required")
    }
    if (!specialization) {
      return res.status(400).send("specialization is required")
    }
    if (!programTrack) {
      return res.status(400).send("programTrack is required")
    }
    if (!statement) {
      return res.status(400).send("statement is required")
    }
    if (!qualification) {
      return res.status(400).send("qualification is required")
    }
    if (!phone) {
      return res.status(400).send("phone is required")
    }

    if (req.fileValidationError) {
      return res.status(400).json({ message: "Invalid file format. CV must be a PDF; Siwes letter must be PDF or JPEG" })
    }
    const file = req.files?.file?.[0]
    const siwesLetter = req.files?.siwesLetter?.[0]
    if (!file) {
      return res.status(400).json({ message: "No File Received" });
    }

    if (req.body.jobId !== undefined) return res.status(400).json({ message: "Please use the job application form." });

    // Upload CV (+ optional Siwes letter) and persist FIRST, so a failed email
    // never loses the application or its files.
    let application;
    try {
      const cv_url = await uploadBufferToCloudinary(file.buffer);
      const siwesLetter_url = siwesLetter
        ? await uploadBufferToCloudinary(siwesLetter.buffer)
        : undefined;
      application = await EtmpdpApplication.create({
        program: "Ignite",
        ...attendance,
        fullName, email, phone, location, qualification, statement, specialization, programTrack,
        residentialInterest: (residentialInterest || "").trim(),
        cv_url, siwesLetter_url,
      });
    } catch (error) {
      console.error("ETMPDP (Ignite) save error:", error);
      return res.status(500).json({ status: "error", message: "Could not submit your application. Please try again." });
    }

    const mailOptions = {
      from: EMAIL_FROM,
      to: "etmpdp.mentorship@elonatech.com.ng",
      subject: `New ETMPDP Ignite Application — ${fullName}`,
      html: `<!DOCTYPE html>
        <html xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" lang="en">
        <head>
          <title>ETMPDP Ignite Application</title>
          <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch><o:AllowPNG/></o:OfficeDocumentSettings></xml><![endif]-->
          <!--[if !mso]><!-->
          <link href="https://fonts.googleapis.com/css2?family=Oswald:wght@400;600;700&family=Oxygen:wght@300;400;700&display=swap" rel="stylesheet" type="text/css">
          <!--<![endif]-->
          <style>
            * { box-sizing: border-box; }
            body { margin: 0; padding: 0; }
            a[x-apple-data-detectors] { color: inherit !important; text-decoration: inherit !important; }
            #MessageViewBody a { color: inherit; text-decoration: none; }
            p { line-height: inherit; }
            .image_block img+div { display: none; }
            @media (max-width: 640px) {
              .row-content { width: 100% !important; }
              .stack .column { width: 100%; display: block; }
              .field-row td { display: block !important; width: 100% !important; }
            }
          </style>
        </head>
        <body style="background-color: #e8ecf0; margin: 0; padding: 0; -webkit-text-size-adjust: none; text-size-adjust: none;">
          <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
            style="mso-table-lspace:0pt; mso-table-rspace:0pt; background-color:#e8ecf0;">
            <tbody><tr><td style="padding: 24px 0;">

              <!-- HEADER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt; mso-table-rspace:0pt; width:620px; max-width:100%; margin:0 auto; border-radius:8px 8px 0 0; overflow:hidden; background-color:#11253d;">
                <tbody><tr>
                  <td style="padding: 28px 40px; text-align:center;">
                    <img src="https://elonatech.com.ng/static/media/elonatech.c6083e7d06b4cbab7d90.png"
                      width="180" height="auto" alt="Elonatech" style="display:block; margin:0 auto 16px; height:auto; border:0;">
                    <div style="display:inline-block; background-color:#34548c; border-radius:4px; padding:4px 14px; margin-bottom:12px;">
                      <span style="font-family: Oxygen, Trebuchet MS, sans-serif; font-size:11px; font-weight:700; color:#ffffff; text-transform:uppercase; letter-spacing:1.5px;">ETMPDP Ignite</span>
                    </div>
                    <h1 style="margin:0; color:#ffffff; font-family: Oswald, sans-serif; font-size:28px; font-weight:700; line-height:1.2;">
                      New ETMPDP Ignite Application
                    </h1>
                    <p style="margin:8px 0 0; color:#a8c4e8; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:13px;">
                      Submitted on ${new Date().toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
                    </p>
                  </td>
                </tr></tbody>
              </table>

              <!-- APPLICANT SUMMARY BAND -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt; mso-table-rspace:0pt; width:620px; max-width:100%; margin:0 auto; background-color:#34548c;">
                <tbody><tr>
                  <td style="padding: 14px 40px; text-align:center;">
                    <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:15px; font-weight:700; color:#ffffff;">
                      ${fullName}
                      <span style="font-weight:400; margin-left:8px;">&#8212; ${specialization}</span>
                    </p>
                  </td>
                </tr></tbody>
              </table>

              <!-- BODY CARD -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt; mso-table-rspace:0pt; width:620px; max-width:100%; margin:0 auto; background-color:#ffffff;">
                <tbody>

                <tr><td style="padding: 32px 40px 0;">
                  <p style="margin:0 0 20px; font-family: Oswald, sans-serif; font-size:13px; font-weight:600; color:#11253d; text-transform:uppercase; letter-spacing:1.5px; border-bottom: 2px solid #11253d; padding-bottom:8px;">
                    Applicant Details
                  </p>

                  <!-- Row: Full Name + Phone -->
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt; mso-table-rspace:0pt; margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding: 12px 12px 12px 0; vertical-align:top; border-bottom:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Full Name</p>
                        <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${fullName}</p>
                      </td>
                      <td width="50%" style="padding: 12px 0 12px 12px; vertical-align:top; border-bottom:1px solid #eeeeee; border-left:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Phone Number</p>
                        <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${phone}</p>
                      </td>
                    </tr></tbody>
                  </table>

                  <!-- Row: Email + Location -->
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt; mso-table-rspace:0pt; margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding: 12px 12px 12px 0; vertical-align:top; border-bottom:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Email Address</p>
                        <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">
                          <a href="mailto:${email}" style="color:#11253d; text-decoration:none;">${email}</a>
                        </p>
                      </td>
                      <td width="50%" style="padding: 12px 0 12px 12px; vertical-align:top; border-bottom:1px solid #eeeeee; border-left:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Location</p>
                        <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${location}</p>
                      </td>
                    </tr></tbody>
                  </table>

                  <!-- Row: Specialization + Program Track -->
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt; mso-table-rspace:0pt; margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding: 12px 12px 12px 0; vertical-align:top; border-bottom:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Specialization</p>
                        <p style="margin:0;">
                          <span style="display:inline-block; background-color:#e8f0fc; color:#11253d; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:13px; font-weight:600; padding:4px 10px; border-radius:20px;">${specialization}</span>
                        </p>
                      </td>
                      <td width="50%" style="padding: 12px 0 12px 12px; vertical-align:top; border-bottom:1px solid #eeeeee; border-left:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Program Track</p>
                        <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${programTrack}</p>
                      </td>
                    </tr></tbody>
                  </table>

                  <!-- Row: Academic Status + Residential Experience -->
                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation"
                    style="mso-table-lspace:0pt; mso-table-rspace:0pt; margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding: 12px 12px 12px 0; vertical-align:top; border-bottom:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Current Academic Status</p>
                        <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${qualification}</p>
                      </td>
                      <td width="50%" style="padding: 12px 0 12px 12px; vertical-align:top; border-bottom:1px solid #eeeeee; border-left:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Residential Experience</p>
                        <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${residentialDisplay}</p>
                      </td>
                    </tr></tbody>
                  </table>

                </td></tr>

                <!-- Personal Statement -->
                <tr><td style="padding: 24px 40px 32px;">
                  <p style="margin:0 0 10px; font-family: Oswald, sans-serif; font-size:13px; font-weight:600; color:#11253d; text-transform:uppercase; letter-spacing:1.5px; border-bottom: 2px solid #11253d; padding-bottom:8px;">
                    Personal Statement
                  </p>
                  <div style="background-color:#f7f9fc; border-left:4px solid #11253d; border-radius:0 6px 6px 0; padding:18px 20px;">
                    <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#333333; line-height:1.8;">${statement}</p>
                  </div>
                  <p style="margin:16px 0 0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:12px; color:#888888; font-style:italic;">
                    CV / Resume is attached to this email.
                  </p>
                </td></tr>

                </tbody>
              </table>

              <!-- FOOTER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="mso-table-lspace:0pt; mso-table-rspace:0pt; width:620px; max-width:100%; margin:0 auto; background-color:#11253d; border-radius:0 0 8px 8px; overflow:hidden;">
                <tbody><tr>
                  <td style="padding: 24px 40px; text-align:center;">
                    <p style="margin:0 0 4px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:12px; font-weight:700; color:#ffffff;">
                      Elonatech Nigeria Limited &copy; ${new Date().getFullYear()} &mdash; All rights reserved
                    </p>
                    <p style="margin:0 0 8px; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:11px; color:#7a9cc4;">
                      You can view our <a href="http://www.elonatech.com.ng/policy" target="_blank" rel="noopener" style="color:#56B500; text-decoration:underline;">Privacy Policy</a>.
                    </p>
                    <p style="margin:0; font-family: Oxygen, Trebuchet MS, sans-serif; font-size:11px; color:#7a9cc4;">
                      This notification was generated by the Elonatech ETMPDP Ignite Application system.
                    </p>
                  </td>
                </tr></tbody>
              </table>

            </td></tr></tbody>
          </table>
        </body>
        </html>`,
      attachments: [
        {
          filename: file.originalname,
          content: file.buffer.toString('base64'),
          encoding: 'base64'
        },
        ...(siwesLetter ? [{
          filename: siwesLetter.originalname,
          content: siwesLetter.buffer.toString('base64'),
          encoding: 'base64'
        }] : [])
      ]
    }

    try {
      await transporter.sendMail(mailOptions)
      application.emailSent = true;
      await application.save();
    } catch (error) {
      // Application already saved — a failed email is not a failed submission.
      console.error("Ignite email error:", error);
    }

    await sendEtmpdpConfirmation({ email, fullName, program: "ETMPDP Ignite", specialization: specialization, attendanceAvailability: attendance.attendanceAvailability });

    // Residential Experience — acknowledge interest only when the applicant opted in.
    if (wantsResidential(residentialInterest)) {
      await sendResidentialInterestEmail({ toEmail: email, fullName, program: "ETMPDP Ignite" });
    }

    res.json({
      status: "success",
      message: "Application submitted successfully"
    });
  } catch (error) {
    console.error("Ignite handler error: ", error);
    res.status(500).json({
      status: "error",
      message: "Failed to send email"
    });
  }

}


/* =============================================================================
   ETMPDP Residential Accommodation request — notification only.
   Sent from the Residential Experience page's on-page request form. No file
   uploads, no DB record, no applicant confirmation email (matches ETMPDP).
   ============================================================================= */
const residentialEmail = async (req, res) => {
  const {
    fullName,
    email,
    phone,
    pathway,
    programChoice,
    programChoiceLabel,
    paymentPreference,
    deliveryMode,
    startPeriod,
    requiresAccommodation,
    additionalInfo,
    acknowledged,
  } = req.body;

  if (!fullName || !fullName.trim()) {
    return res.status(400).json({ status: "error", message: "Full name is required" });
  }
  if (!email || !EMAIL_REGEX.test(email)) {
    return res.status(400).json({ status: "error", message: "A valid email address is required" });
  }
  if (!phone || !phone.trim()) {
    return res.status(400).json({ status: "error", message: "Phone number is required" });
  }
  if (!pathway || !pathway.trim()) {
    return res.status(400).json({ status: "error", message: "ETMPDP pathway is required" });
  }
  if (!programChoice || !programChoice.trim()) {
    return res.status(400).json({ status: "error", message: `${programChoiceLabel || "Program selection"} is required` });
  }

  const choiceLabel = (programChoiceLabel && programChoiceLabel.trim()) || "Program Selection";

  // startPeriod now comes from a native <input type="date"> (YYYY-MM-DD) —
  // render it as a friendly date rather than the raw ISO string.
  const startPeriodDisplay = (() => {
    if (!startPeriod) return "Not specified";
    const d = new Date(`${startPeriod}T00:00:00`);
    return Number.isNaN(d.getTime())
      ? startPeriod
      : d.toLocaleDateString("en-NG", { day: "numeric", month: "long", year: "numeric" });
  })();
  const addInfo = (additionalInfo && additionalInfo.trim()) || "None provided";

  // Fee is looked up server-side (not trusted from the client) and rendered
  // with the HTML numeric entity for ₦ — a literal ₦ character sent through
  // multipart form fields has shown up as "?" in some environments, so the
  // entity sidesteps any transport/encoding risk entirely.
  const NAIRA = "&#8358;";
  const nairaHtml = (n) => `${NAIRA}${Number(n).toLocaleString("en-NG")}`;
  const RESIDENTIAL_FEES = {
    "ETMPDP Core": { total: 1000000, first: 600000, second: 400000 },
    "Ignite Foundation (3 Months)": { total: 350000, first: 210000, second: 140000 },
    "Ignite Professional (4 Months)": { total: 450000, first: 270000, second: 180000 },
    "Ignite Executive (6 Months)": { total: 600000, first: 360000, second: 240000 },
  };
  const feeInfo =
    pathway === "ETMPDP Core"
      ? RESIDENTIAL_FEES["ETMPDP Core"]
      : RESIDENTIAL_FEES[programChoice];
  const feeTotal = feeInfo ? nairaHtml(feeInfo.total) : "To be confirmed";
  const feePlan = feeInfo
    ? `${nairaHtml(feeInfo.first)} first + ${nairaHtml(feeInfo.second)} second`
    : "To be confirmed";

  try {
    await transporter.sendMail({
      from: EMAIL_FROM,
      to: "etmpdp.mentorship@elonatech.com.ng",
      subject: `Residential Accommodation Request — ${fullName}`,
      html: `<!DOCTYPE html>
        <html lang="en">
        <head>
          <meta http-equiv="Content-Type" content="text/html; charset=utf-8">
          <meta name="viewport" content="width=device-width, initial-scale=1.0">
          <link href="https://fonts.googleapis.com/css2?family=Oswald:wght@400;600;700&family=Oxygen:wght@300;400;700&display=swap" rel="stylesheet" type="text/css">
          <style>
            * { box-sizing: border-box; }
            body { margin: 0; padding: 0; }
            @media (max-width: 640px) {
              .field-row td { display: block !important; width: 100% !important; }
            }
          </style>
        </head>
        <body style="background-color:#e8ecf0; margin:0; padding:0;">
          <table width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="background-color:#e8ecf0;">
            <tbody><tr><td style="padding:24px 0;">

              <!-- HEADER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="width:620px; max-width:100%; margin:0 auto; border-radius:8px 8px 0 0; overflow:hidden; background-color:#11253d;">
                <tbody><tr>
                  <td style="padding:28px 40px; text-align:center;">
                    <img src="https://elonatech.com.ng/static/media/elonatech.c6083e7d06b4cbab7d90.png"
                      width="180" height="auto" alt="Elonatech" style="display:block; margin:0 auto 16px; height:auto; border:0;">
                    <div style="display:inline-block; background-color:#dc3545; border-radius:4px; padding:4px 14px; margin-bottom:12px;">
                      <span style="font-family:Oxygen, Trebuchet MS, sans-serif; font-size:11px; font-weight:700; color:#ffffff; text-transform:uppercase; letter-spacing:1.5px;">Residential Experience</span>
                    </div>
                    <h1 style="margin:0; color:#ffffff; font-family:Oswald, sans-serif; font-size:28px; font-weight:700; line-height:1.2;">
                      Residential Accommodation Request
                    </h1>
                    <p style="margin:8px 0 0; color:#a8c4e8; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:13px;">
                      Submitted on ${new Date().toLocaleDateString('en-NG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
                    </p>
                  </td>
                </tr></tbody>
              </table>

              <!-- APPLICANT SUMMARY BAND -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="width:620px; max-width:100%; margin:0 auto; background-color:#dc3545;">
                <tbody><tr>
                  <td style="padding:14px 40px; text-align:center;">
                    <p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:15px; font-weight:700; color:#ffffff;">
                      ${fullName}
                      <span style="font-weight:400; margin-left:8px;">&#8212; ${pathway}</span>
                    </p>
                  </td>
                </tr></tbody>
              </table>

              <!-- BODY CARD -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="width:620px; max-width:100%; margin:0 auto; background-color:#ffffff;">
                <tbody>
                <tr><td style="padding:32px 40px 0;">
                  <p style="margin:0 0 20px; font-family:Oswald, sans-serif; font-size:13px; font-weight:600; color:#11253d; text-transform:uppercase; letter-spacing:1.5px; border-bottom:2px solid #11253d; padding-bottom:8px;">
                    Request Details
                  </p>

                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0; vertical-align:top; border-bottom:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Email Address</p>
                        <p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;"><a href="mailto:${email}" style="color:#11253d; text-decoration:none;">${email}</a></p>
                      </td>
                      <td width="50%" style="padding:12px 0 12px 12px; vertical-align:top; border-bottom:1px solid #eeeeee; border-left:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Phone Number</p>
                        <p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${phone}</p>
                      </td>
                    </tr></tbody>
                  </table>

                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0; vertical-align:top; border-bottom:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">ETMPDP Pathway</p>
                        <p style="margin:0;"><span style="display:inline-block; background-color:#e8f0fc; color:#34548c; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:13px; font-weight:600; padding:4px 10px; border-radius:20px;">${pathway}</span></p>
                      </td>
                      <td width="50%" style="padding:12px 0 12px 12px; vertical-align:top; border-bottom:1px solid #eeeeee; border-left:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">${choiceLabel}</p>
                        <p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${programChoice}</p>
                      </td>
                    </tr></tbody>
                  </table>

                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0; vertical-align:top; border-bottom:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Applicable Residential Fee</p>
                        <p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:14px; font-weight:700; color:#34548c;">${feeTotal}</p>
                        <p style="margin:2px 0 0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:12px; color:#6c757d;">${feePlan}</p>
                      </td>
                      <td width="50%" style="padding:12px 0 12px 12px; vertical-align:top; border-bottom:1px solid #eeeeee; border-left:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Payment Preference</p>
                        <p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${paymentPreference || "Not specified"}</p>
                      </td>
                    </tr></tbody>
                  </table>

                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0; vertical-align:top; border-bottom:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Delivery Mode</p>
                        <p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${deliveryMode || "Not specified"}</p>
                      </td>
                      <td width="50%" style="padding:12px 0 12px 12px; vertical-align:top; border-bottom:1px solid #eeeeee; border-left:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Preferred Start</p>
                        <p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${startPeriodDisplay}</p>
                      </td>
                    </tr></tbody>
                  </table>

                  <table class="field-row" width="100%" border="0" cellpadding="0" cellspacing="0" role="presentation" style="margin-bottom:4px;">
                    <tbody><tr>
                      <td width="50%" style="padding:12px 12px 12px 0; vertical-align:top; border-bottom:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Requires Accommodation</p>
                        <p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${requiresAccommodation || "No"}</p>
                      </td>
                      <td width="50%" style="padding:12px 0 12px 12px; vertical-align:top; border-bottom:1px solid #eeeeee; border-left:1px solid #eeeeee;">
                        <p style="margin:0 0 3px; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:10px; font-weight:700; color:#11253d; text-transform:uppercase; letter-spacing:1px;">Acknowledgement Accepted</p>
                        <p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#222222;">${acknowledged || "No"}</p>
                      </td>
                    </tr></tbody>
                  </table>
                </td></tr>

                <tr><td style="padding:20px 40px 32px;">
                  <p style="margin:0 0 10px; font-family:Oswald, sans-serif; font-size:13px; font-weight:600; color:#11253d; text-transform:uppercase; letter-spacing:1.5px; border-bottom:2px solid #11253d; padding-bottom:8px;">
                    Additional Information
                  </p>
                  <div style="background-color:#f7f9fc; border-left:4px solid #11253d; border-radius:0 6px 6px 0; padding:18px 20px;">
                    <p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:14px; color:#333333; line-height:1.8;">${addInfo}</p>
                  </div>
                </td></tr>
                </tbody>
              </table>

              <!-- FOOTER -->
              <table align="center" width="620" border="0" cellpadding="0" cellspacing="0" role="presentation"
                style="width:620px; max-width:100%; margin:0 auto; background-color:#11253d; border-radius:0 0 8px 8px; overflow:hidden;">
                <tbody><tr>
                  <td style="padding:24px 40px; text-align:center;">
                    <p style="margin:0 0 4px; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:12px; font-weight:700; color:#ffffff;">
                      Elonatech Nigeria Limited &copy; ${new Date().getFullYear()} &mdash; All rights reserved
                    </p>
                    <p style="margin:0; font-family:Oxygen, Trebuchet MS, sans-serif; font-size:11px; color:#7a9cc4;">
                      This notification was generated by the Elonatech ETMPDP Residential Experience request form.
                    </p>
                  </td>
                </tr></tbody>
              </table>

            </td></tr></tbody>
          </table>
        </body>
        </html>`,
    });

    return res.json({ status: "success", message: "Residential request submitted successfully" });
  } catch (error) {
    console.error("Residential request error:", error);
    return res.status(500).json({ status: "error", message: "Failed to send residential request" });
  }
};



const describeJobEmailFailure = (error) => {
  const message = String(error?.message || "");
  const status = message.match(/Brevo API (\d{3})/i)?.[1];
  if (message.includes("BREVO_API_KEY is not set")) return "Brevo API key is missing.";
  if (status === "401" || status === "403") return "Brevo rejected the API credentials or permissions.";
  if (status === "429") return "Brevo rate limit reached.";
  if (status === "400" && /email is not valid in to/i.test(message)) return "Brevo rejected the applicant email address.";
  if (status === "400") return "Brevo rejected the message. Check the sender and recipient addresses.";
  if (status) return "Brevo returned HTTP " + status + ".";
  return "Could not reach the email service. Check the server logs.";
};

const etmpdpJobEmail = async (req, res) => {
  try {
    const programPath = req.body?.programPath;
    if (!["Core", "Ignite"].includes(programPath)) {
      return res.status(400).json({ message: "Please select Core or Ignite." });
    }
    const fields = ["fullName", "email", "phone", "location", "specialization", "statement", "jobId",
      ...(programPath === "Core" ? ["qualification", "graduateStatus"] : ["programTrack", "academicStatus"])];
    const values = {};
    for (const field of fields) {
      if (typeof req.body?.[field] !== "string" || !req.body[field].trim()) {
        return res.status(400).json({ message: "All application fields are required." });
      }
      values[field] = req.body[field].trim();
    }
    const { fullName, email, phone, location, qualification, graduateStatus, specialization, statement, jobId, programTrack, academicStatus } = values;
    if (!/^[^\s@]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/i.test(email)) {
      return res.status(400).json({ message: "Please enter a valid email address." });
    }
    if (statement.length < 50 || statement.length > 1000 ||
        !/^[0-9a-fA-F]{24}$/.test(jobId) || fullName.length > 200 || phone.length > 30 ||
        location.length > 200 || (qualification?.length || 0) > 100 || (graduateStatus?.length || 0) > 100 ||
        (programTrack?.length || 0) > 200 || (academicStatus?.length || 0) > 100 || specialization.length > 200) {
      return res.status(400).json({ message: "Please check your application details." });
    }
    const file = req.files?.file?.[0] || req.file;
    const siwesLetter = req.files?.siwesLetter?.[0];
    if (req.fileValidationError || !file || file.mimetype !== "application/pdf" || file.size > 15 * 1024 * 1024) {
      return res.status(400).json({ message: "Please upload a PDF CV of up to 15 MB." });
    }
    if (siwesLetter && (programPath !== "Ignite" || !["application/pdf", "image/jpeg"].includes(siwesLetter.mimetype) || siwesLetter.size > 15 * 1024 * 1024)) {
      return res.status(400).json({ message: "Siwes letters are available for Ignite only and must be PDF or JPEG up to 15 MB." });
    }
    const job = await Job.findOne({
      _id: jobId, status: "Active",
      deletedAt: null, applicationFormType: { $in: ["Etmpdp", "EtmpdpCore", "EtmpdpIgnite"] },
    }).select("_id title").lean();
    if (!job) return res.status(400).json({ message: "This ETMPDP job is unavailable." });

    const cv_url = await uploadBufferToCloudinary(file.buffer, "job-applications");
    const siwesLetter_url = siwesLetter ? await uploadBufferToCloudinary(siwesLetter.buffer, "job-applications") : undefined;
    const [firstname, ...lastNames] = fullName.split(/\s+/);
    const application = await JobApplication.create({
      job: job._id, jobTitle: job.title, applicationFormType: "Etmpdp",
      fullName, firstname, lastname: lastNames.join(" "), email, number: phone,
      address: location, programPath, qualification, graduateStatus, programTrack, academicStatus, specialization, statement, cv_url, siwesLetter_url,
    });
    try {
      await Notification.create({
        type: "NEW_JOB_APPLICATION",
        message: fullName + " applied for " + job.title,
        link: "/dashboard/job-applications?id=" + application._id,
        relatedId: application._id,
      });
    } catch (error) {
      console.error("Job application notification error:", error);
    }
    let emailAccepted = false;
    try {
      await transporter.sendMail({
        from: EMAIL_FROM, to: email, bcc: ["recruitment@elonatech.com.ng"],
        subject: "Job application received",
        html: "<p>We have received your application. Thank you for applying.</p>",
      });
      emailAccepted = true;
    } catch (error) {
      const emailDeliveryError = describeJobEmailFailure(error);
      console.error("ETMPDP job email error:", emailDeliveryError);
      try {
        await JobApplication.updateOne({ _id: application._id }, { $set: { emailDeliveryError } });
      } catch (saveError) {
        console.error("Could not save job email failure status:", saveError.message);
      }
    }
    if (emailAccepted) {
      try {
        await JobApplication.updateOne({ _id: application._id }, { $set: { emailSent: true }, $unset: { emailDeliveryError: 1 } });
      } catch (saveError) {
        console.error("Email accepted but status could not be saved:", saveError.message);
      }
    }
    return res.json({ status: "success", message: "Application submitted successfully" });
  } catch (error) {
    console.error("ETMPDP job application error:", error);
    return res.status(500).json({ message: "Could not submit application. Please try again." });
  }
};

module.exports = { etmpdpJobEmail, jobEmail, quoteEmail, consultEmail, contactEmail, checkoutEmail, retainerEmail, sessionEmail, reasonContactEmail, emptdpEmail, igniteEmail, residentialEmail }