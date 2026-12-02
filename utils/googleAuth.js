const { OAuth2Client } = require('google-auth-library');

const oauth2Client = new OAuth2Client();

/**
 * Collect all configured Google OAuth Client IDs from environment variables.
 * Supports Web (Flutter serverClientId), Android, iOS, or comma-separated lists.
 */
function getAllowedGoogleClientIds() {
  const singleKeys = [
    process.env.GOOGLE_CLIENT_ID,
  ];

  const multiKeys = (process.env.GOOGLE_CLIENT_IDS || '')
    .split(',')
    .map((id) => id.trim());

  return [...new Set([...singleKeys, ...multiKeys].filter(Boolean))];
}

/**
 * Verify a Google OAuth token (`idToken` preferred, `accessToken` supported as fallback).
 * Returns normalized Google user profile fields or throws an error with `statusCode`.
 */
async function verifyGoogleToken({ idToken, accessToken }) {
  const allowedClientIds = getAllowedGoogleClientIds();

  if (allowedClientIds.length === 0) {
    const err = new Error('Google OAuth is not configured on the server (missing GOOGLE_CLIENT_ID)');
    err.statusCode = 500;
    throw err;
  }

  if (idToken) {
    let payload;
    try {
      const ticket = await oauth2Client.verifyIdToken({
        idToken,
        audience: allowedClientIds
      });
      payload = ticket.getPayload();
    } catch (verifyErr) {
      const err = new Error('Invalid or expired Google ID token');
      err.statusCode = 401;
      throw err;
    }

    if (!payload || !payload.sub || !payload.email) {
      const err = new Error('Google account email is missing from token');
      err.statusCode = 401;
      throw err;
    }

    if (!payload.email_verified) {
      const err = new Error('Google email address is not verified');
      err.statusCode = 401;
      throw err;
    }

    return {
      googleId: payload.sub,
      email: payload.email.toLowerCase().trim(),
      name: payload.name || '',
      picture: payload.picture || ''
    };
  }

  if (accessToken) {
    let tokenInfo;
    try {
      tokenInfo = await oauth2Client.getTokenInfo(accessToken);
    } catch (tokenErr) {
      const err = new Error('Invalid or expired Google access token');
      err.statusCode = 401;
      throw err;
    }

    const tokenAudience = tokenInfo.aud || tokenInfo.azp;
    if (!tokenAudience || !allowedClientIds.includes(tokenAudience)) {
      const err = new Error('Google token audience mismatch');
      err.statusCode = 401;
      throw err;
    }

    const response = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` }
    });

    if (!response.ok) {
      const err = new Error('Failed to fetch Google user profile');
      err.statusCode = 401;
      throw err;
    }

    const userInfo = await response.json();
    if (!userInfo.sub || !userInfo.email || !userInfo.email_verified) {
      const err = new Error('Verified Google email is required');
      err.statusCode = 401;
      throw err;
    }

    return {
      googleId: userInfo.sub,
      email: userInfo.email.toLowerCase().trim(),
      name: userInfo.name || '',
      picture: userInfo.picture || ''
    };
  }

  const err = new Error('Please provide a Google idToken or accessToken');
  err.statusCode = 400;
  throw err;
}

module.exports = {
  getAllowedGoogleClientIds,
  verifyGoogleToken
};
