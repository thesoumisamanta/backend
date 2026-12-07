const nodemailer = require('nodemailer');

const EMAIL_TIMEOUT_MS = 10000;

const buildEmailContent = ({ subject, message, html, otp, type }) => {
  const defaultHtml = otp
    ? `<div style="font-family: Arial, sans-serif; padding: 20px; color: #333;">
        <h2 style="color: #2563eb;">Vagabond ${type === 'RESET' ? 'Password Reset' : 'Email Verification'}</h2>
        <p>Your 6-digit verification OTP code is:</p>
        <div style="background: #f1f5f9; padding: 15px; text-align: center; font-size: 24px; font-weight: bold; letter-spacing: 5px; color: #1e293b; border-radius: 8px; margin: 15px 0;">
          ${otp}
        </div>
        <p>This code will expire in 2 minutes. If you did not request this, please ignore this email.</p>
      </div>`
    : `<div style="font-family: Arial, sans-serif; padding: 20px; color: #333; line-height: 1.6;">
        <p>${message ? message.replace(/\n/g, '<br/>') : ''}</p>
      </div>`;

  const textContent = message || (otp ? `Your Vagabond verification OTP code is: ${otp}` : subject);

  return {
    htmlContent: html || defaultHtml,
    textContent,
  };
};

const sendViaBrevo = async ({ email, subject, htmlContent, textContent, fromName }) => {
  const fromEmail = process.env.BREVO_FROM_EMAIL || process.env.SMTP_FROM_EMAIL || process.env.SMTP_USER;
  if (!fromEmail) {
    throw new Error('BREVO_FROM_EMAIL (or SMTP_FROM_EMAIL / SMTP_USER) is required for Brevo');
  }

  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': process.env.BREVO_API_KEY,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      sender: { name: fromName, email: fromEmail },
      to: [{ email }],
      subject,
      htmlContent,
      textContent,
    }),
    signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Brevo API ${response.status}: ${errorBody}`);
  }
};

const sendViaResend = async ({ email, subject, htmlContent, textContent, fromName }) => {
  const fromEmail = process.env.RESEND_FROM_EMAIL || process.env.SMTP_FROM_EMAIL || 'onboarding@resend.dev';

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: `${fromName} <${fromEmail}>`,
      to: [email],
      subject,
      html: htmlContent,
      text: textContent,
    }),
    signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Resend API ${response.status}: ${errorBody}`);
  }
};

const sendViaSmtp = async ({ email, subject, htmlContent, textContent, fromName }) => {
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT) || 587,
    secure: process.env.SMTP_SECURE === 'true',
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: EMAIL_TIMEOUT_MS,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
  });

  const fromEmail = process.env.SMTP_FROM_EMAIL || process.env.SMTP_USER;
  await transporter.sendMail({
    from: `"${fromName}" <${fromEmail}>`,
    to: email,
    subject,
    text: textContent,
    html: htmlContent,
  });
};

const sendEmail = async (options) => {
  const { email, subject, message, html, otp, type = 'VERIFICATION' } = options;

  // Print formatted console log for development / debugging
  console.log('\n==================================================');
  if (otp) {
    console.log(`🔐 ${type} OTP GENERATED FOR: ${email}`);
    console.log(`🔑 OTP CODE: ${otp}`);
    console.log(`⏰ EXPIRES IN: 2 MINUTES`);
  } else {
    console.log(`📧 [${type}] EMAIL NOTIFICATION FOR: ${email}`);
    console.log(`📋 SUBJECT: ${subject}`);
    if (message) console.log(`💬 MESSAGE: ${message.substring(0, 100)}${message.length > 100 ? '...' : ''}`);
  }
  console.log('==================================================\n');

  const fromName = process.env.SMTP_FROM_NAME || 'Vagabond';
  const { htmlContent, textContent } = buildEmailContent({ subject, message, html, otp, type });

  try {
    if (process.env.BREVO_API_KEY) {
      await sendViaBrevo({ email, subject, htmlContent, textContent, fromName });
      console.log(`📧 Email successfully sent to ${email} via Brevo API`);
    } else if (process.env.RESEND_API_KEY) {
      await sendViaResend({ email, subject, htmlContent, textContent, fromName });
      console.log(`📧 Email successfully sent to ${email} via Resend API`);
    } else if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
      await sendViaSmtp({ email, subject, htmlContent, textContent, fromName });
      console.log(`📧 Email successfully sent to ${email} via SMTP`);
    }
  } catch (err) {
    console.error('❌ Failed to send email:', err.message);
  }
};

module.exports = sendEmail;
