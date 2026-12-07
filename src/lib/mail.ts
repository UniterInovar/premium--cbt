import nodemailer from "nodemailer";

const PLACEHOLDER_TOKENS = [
  "your_resend_api_key_here",
  "your_brevo_api_key_here",
  "your_smtp_user",
  "your_smtp_password",
  "smtp.example.com",
];

function isConfigured(val?: string | null): val is string {
  if (!val) return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  return !PLACEHOLDER_TOKENS.some((token) => trimmed.includes(token));
}

function getBaseUrl(): string {
  if (process.env.NEXTAUTH_URL) {
    return process.env.NEXTAUTH_URL.replace(/\/$/, "");
  }
  if (process.env.RENDER_EXTERNAL_URL) {
    return process.env.RENDER_EXTERNAL_URL.replace(/\/$/, "");
  }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  return "http://localhost:3000";
}

function parseFromHeader(rawFrom: string): { name?: string; email: string } {
  const match = rawFrom.match(/^(?:"?([^"]*)"?\s*)?<([^>]+)>$/);
  if (match) {
    return {
      name: match[1]?.trim() || undefined,
      email: match[2].trim(),
    };
  }
  return { email: rawFrom.trim() };
}

async function sendViaResend({
  apiKey,
  from,
  to,
  subject,
  html,
}: {
  apiKey: string;
  from: string;
  to: string;
  subject: string;
  html: string;
}) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject,
      html,
    }),
    signal: AbortSignal.timeout(10000),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Resend API error (${res.status}): ${data?.message || JSON.stringify(data)}`);
  }

  console.log(`[Email Sent via Resend] To: ${to} | ID: ${data?.id || "ok"}`);
  return { messageId: data?.id || "resend-ok" };
}

async function sendViaBrevo({
  apiKey,
  from,
  to,
  subject,
  html,
}: {
  apiKey: string;
  from: string;
  to: string;
  subject: string;
  html: string;
}) {
  const sender = parseFromHeader(from);
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "api-key": apiKey,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      sender: sender.name ? { name: sender.name, email: sender.email } : { email: sender.email },
      to: [{ email: to }],
      subject,
      htmlContent: html,
    }),
    signal: AbortSignal.timeout(10000),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`Brevo API error (${res.status}): ${data?.message || JSON.stringify(data)}`);
  }

  console.log(`[Email Sent via Brevo] To: ${to} | ID: ${data?.messageId || "ok"}`);
  return { messageId: data?.messageId || "brevo-ok" };
}

async function sendViaWebhook({
  url,
  secret,
  from,
  to,
  subject,
  html,
}: {
  url: string;
  secret?: string;
  from: string;
  to: string;
  subject: string;
  html: string;
}) {
  if (!url.startsWith("https://")) {
    throw new Error("MAIL_WEBHOOK_URL must use https://");
  }

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      secret: secret || undefined,
      from,
      to,
      subject,
      html,
    }),
    signal: AbortSignal.timeout(12000),
  });

  const text = await res.text().catch(() => "");
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {}

  if (!res.ok || parsed?.ok === false) {
    throw new Error(`Mail webhook error (${res.status}): ${parsed?.error || text.slice(0, 200)}`);
  }

  console.log(`[Email Sent via Webhook] To: ${to}`);
  return { messageId: parsed?.messageId || "webhook-ok" };
}

let smtpTransporterCache: nodemailer.Transporter | null = null;

async function getSmtpTransporter(): Promise<nodemailer.Transporter | null> {
  if (smtpTransporterCache) return smtpTransporterCache;

  const timeoutOpts = {
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 10000,
  };

  if (isConfigured(process.env.EMAIL_SERVER)) {
    smtpTransporterCache = nodemailer.createTransport(process.env.EMAIL_SERVER, timeoutOpts as any);
    return smtpTransporterCache;
  }

  if (
    isConfigured(process.env.EMAIL_SERVER_HOST) &&
    isConfigured(process.env.EMAIL_SERVER_USER) &&
    isConfigured(process.env.EMAIL_SERVER_PASSWORD)
  ) {
    const port = Number(process.env.EMAIL_SERVER_PORT) || 587;
    smtpTransporterCache = nodemailer.createTransport({
      host: process.env.EMAIL_SERVER_HOST,
      port,
      secure: port === 465,
      auth: {
        user: process.env.EMAIL_SERVER_USER,
        pass: process.env.EMAIL_SERVER_PASSWORD,
      },
      ...timeoutOpts,
    });
    return smtpTransporterCache;
  }

  if (process.env.NODE_ENV !== "production") {
    console.log("No email provider configured; falling back to Ethereal test account (dev only)");
    const testAccount = await nodemailer.createTestAccount();
    smtpTransporterCache = nodemailer.createTransport({
      host: "smtp.ethereal.email",
      port: 587,
      secure: false,
      auth: {
        user: testAccount.user,
        pass: testAccount.pass,
      },
      ...timeoutOpts,
    });
    return smtpTransporterCache;
  }

  return null;
}

export async function sendEmail({ to, subject, html }: { to: string; subject: string; html: string }) {
  try {
    // Prefer HTTPS email APIs first (fast and never blocked by Render/cloud SMTP port restrictions)
    if (isConfigured(process.env.BREVO_API_KEY)) {
      const from = isConfigured(process.env.EMAIL_FROM)
        ? process.env.EMAIL_FROM
        : '"Premium CBT" <no-reply@premiumcbt.com>';
      return await sendViaBrevo({
        apiKey: process.env.BREVO_API_KEY.trim(),
        from,
        to,
        subject,
        html,
      });
    }

    if (isConfigured(process.env.RESEND_API_KEY)) {
      const from = isConfigured(process.env.EMAIL_FROM)
        ? process.env.EMAIL_FROM
        : "Premium CBT <onboarding@resend.dev>";
      return await sendViaResend({
        apiKey: process.env.RESEND_API_KEY.trim(),
        from,
        to,
        subject,
        html,
      });
    }

    if (isConfigured(process.env.MAIL_WEBHOOK_URL)) {
      const from = isConfigured(process.env.EMAIL_FROM)
        ? process.env.EMAIL_FROM
        : '"Premium CBT" <no-reply@premiumcbt.com>';
      return await sendViaWebhook({
        url: process.env.MAIL_WEBHOOK_URL.trim(),
        secret: process.env.MAIL_WEBHOOK_SECRET?.trim(),
        from,
        to,
        subject,
        html,
      });
    }

    const transporter = await getSmtpTransporter();
    if (!transporter) {
      throw new Error(
        "Email service is not configured. Add BREVO_API_KEY (or RESEND_API_KEY + verified domain) in your Render environment variables."
      );
    }

    const from = isConfigured(process.env.EMAIL_FROM)
      ? process.env.EMAIL_FROM
      : '"Premium CBT" <no-reply@premiumcbt.com>';

    const info = await transporter.sendMail({
      from,
      to,
      subject,
      html,
    });

    console.log("-----------------------------------------");
    console.log(`[Email Sent] To: ${to} | Subject: "${subject}"`);
    console.log("Message ID:", info.messageId);
    const previewUrl = nodemailer.getTestMessageUrl(info);
    if (previewUrl) {
      console.log(`[Email Preview Link]: ${previewUrl}`);
    }
    console.log("-----------------------------------------");

    return info;
  } catch (error) {
    console.error("Failed to send email:", error);
    throw error;
  }
}

/**
 * Account Activation Email
 */
export async function sendActivationEmail(email: string, token: string) {
  const baseUrl = getBaseUrl();
  const activationLink = `${baseUrl}/activate?token=${token}`;

  await sendEmail({
    to: email,
    subject: "Activate your Premium CBT account",
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; padding: 28px; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff; color: #1e293b;">
        <div style="text-align: center; margin-bottom: 24px;">
          <h1 style="color: #6366f1; margin: 0; font-size: 26px;">🎓 Premium CBT</h1>
          <p style="color: #64748b; font-size: 14px; margin-top: 4px;">Welcome to the next generation test platform</p>
        </div>
        
        <h2 style="color: #0f172a; font-size: 20px; margin-bottom: 12px;">Activate Your Account</h2>
        <p style="font-size: 15px; line-height: 1.6; color: #334155;">
          Thank you for signing up! Before you can log in and start practicing exams, please verify your email address by clicking the button below:
        </p>
        
        <div style="text-align: center; margin: 32px 0;">
          <a href="${activationLink}" style="background-color: #6366f1; color: #ffffff; padding: 14px 32px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 15px; display: inline-block; box-shadow: 0 4px 12px rgba(99, 102, 241, 0.25);">Activate My Account</a>
        </div>
        
        <p style="font-size: 13px; color: #64748b; line-height: 1.5;">
          This activation link is valid for <strong>24 hours</strong>. If you did not create an account on Premium CBT, please disregard this email.
        </p>
        
        <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 24px 0;" />
        <p style="font-size: 12px; color: #94a3b8; word-break: break-all; margin: 0;">
          If the button above does not work, copy and paste this URL into your browser:<br/>
          <a href="${activationLink}" style="color: #6366f1;">${activationLink}</a>
        </p>
      </div>
    `,
  });
}

/**
 * Forgot / Reset Password Email
 */
export async function sendPasswordResetEmail(email: string, token: string) {
  const baseUrl = getBaseUrl();
  const resetLink = `${baseUrl}/reset-password?token=${token}`;

  await sendEmail({
    to: email,
    subject: "Reset your Premium CBT password",
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 580px; margin: 0 auto; padding: 28px; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff; color: #1e293b;">
        <div style="text-align: center; margin-bottom: 24px;">
          <h1 style="color: #6366f1; margin: 0; font-size: 26px;">🎓 Premium CBT</h1>
        </div>
        
        <h2 style="color: #0f172a; font-size: 20px; margin-bottom: 12px;">Password Reset Request</h2>
        <p style="font-size: 15px; line-height: 1.6; color: #334155;">
          We received a request to reset the password for your account associated with <strong>${email}</strong>. Click the button below to choose a new password:
        </p>
        
        <div style="text-align: center; margin: 32px 0;">
          <a href="${resetLink}" style="background-color: #6366f1; color: #ffffff; padding: 14px 32px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 15px; display: inline-block; box-shadow: 0 4px 12px rgba(99, 102, 241, 0.25);">Reset Password</a>
        </div>
        
        <p style="font-size: 13px; color: #64748b; line-height: 1.5;">
          This reset link will expire in <strong>1 hour</strong>. If you didn't request a password reset, you can safely ignore this email.
        </p>
        
        <hr style="border: 0; border-top: 1px solid #e2e8f0; margin: 24px 0;" />
        <p style="font-size: 12px; color: #94a3b8; word-break: break-all; margin: 0;">
          If the button above does not work, copy and paste this link into your browser:<br/>
          <a href="${resetLink}" style="color: #6366f1;">${resetLink}</a>
        </p>
      </div>
    `,
  });
}
