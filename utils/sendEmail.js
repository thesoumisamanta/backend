const nodemailer = require('nodemailer');

const EMAIL_TIMEOUT_MS = 10000;

const sanitizeHeader = (value = '') => String(value).replace(/[\r\n]+/g, ' ').trim();

const encodeSubject = (subject) =>
  `=?UTF-8?B?${Buffer.from(sanitizeHeader(subject), 'utf8').toString('base64')}?=`;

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

const buildRawMimeMessage = ({ fromName, fromEmail, to, subject, textContent, htmlContent }) => {
  const boundary = `vagabond_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const fromHeader = fromEmail
    ? `"${sanitizeHeader(fromName)}" <${sanitizeHeader(fromEmail)}>`
    : sanitizeHeader(fromName);

  const lines = [
    ...(fromEmail ? [`From: ${fromHeader}`] : []),
    `To: ${sanitizeHeader(to)}`,
    `Subject: ${encodeSubject(subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(textContent, 'utf8').toString('base64'),
    '',
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(htmlContent, 'utf8').toString('base64'),
    '',
    `--${boundary}--`,
  ];

  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
};

const fetchGmailAccessToken = async ({ clientId, clientSecret, refreshToken }) => {
  const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
  });

  if (!tokenResponse.ok) {
    const errorBody = await tokenResponse.text();
    throw new Error(`Gmail OAuth token error ${tokenResponse.status}: ${errorBody}`);
  }

  const tokenData = await tokenResponse.json();
  if (!tokenData.access_token) {
    throw new Error('Gmail OAuth response missing access_token');
  }

  return tokenData.access_token;
};

const sendViaGmailApi = async ({ email, subject, htmlContent, textContent, fromName }) => {
  const clientId = process.env.GMAIL_CLIENT_ID || process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GMAIL_CLIENT_SECRET;
  const refreshToken = process.env.GMAIL_REFRESH_TOKEN;
  const fromEmail = process.env.GMAIL_USER || process.env.SMTP_FROM_EMAIL || process.env.SMTP_USER;

  const accessToken = await fetchGmailAccessToken({ clientId, clientSecret, refreshToken });
  const raw = buildRawMimeMessage({
    fromName,
    fromEmail,
    to: email,
    subject,
    textContent,
    htmlContent,
  });

  const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raw }),
    signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
  });

  if (!response.ok) {
    const errorBody = await response.text();
    throw new Error(`Gmail API ${response.status}: ${errorBody}`);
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

  const hasGmailApiConfig =
    Boolean(process.env.GMAIL_CLIENT_ID || process.env.GOOGLE_CLIENT_ID) &&
    Boolean(process.env.GMAIL_CLIENT_SECRET) &&
    Boolean(process.env.GMAIL_REFRESH_TOKEN);

  try {
    if (hasGmailApiConfig) {
      await sendViaGmailApi({ email, subject, htmlContent, textContent, fromName });
      console.log(`📧 Email successfully sent to ${email} via Gmail API`);
    } else if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) {
      await sendViaSmtp({ email, subject, htmlContent, textContent, fromName });
      console.log(`📧 Email successfully sent to ${email} via SMTP`);
    }
  } catch (err) {
    console.error('❌ Failed to send email:', err.message);
  }
};

module.exports = sendEmail;
