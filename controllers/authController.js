const User = require('../models/user.js');
const sendEmail = require('../utils/sendEmail.js');
const { verifyGoogleToken } = require('../utils/googleAuth.js');

const dispatchOtpEmail = ({ email, subject, otp, type }) => {
  sendEmail({ email, subject, otp, type }).catch((err) => {
    console.error('❌ Failed to dispatch OTP email:', err.message);
  });
};

// Send tokens in cookies & data object
const sendTokens = async (user, statusCode, res, message = 'Login successful', extraData = {}) => {
  const accessToken = user.getAccessToken();
  const refreshToken = user.getRefreshToken();

  // Save refresh token to database
  await User.findByIdAndUpdate(user._id, { refreshToken });

  const accessTokenOptions = {
    expires: new Date(Date.now() + 24 * 60 * 60 * 1000), // 24 hours
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict'
  };

  const refreshTokenOptions = {
    expires: new Date(
      Date.now() + process.env.COOKIE_EXPIRE * 24 * 60 * 60 * 1000
    ), // 7 days
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict'
  };

  res
    .status(statusCode)
    .cookie('accessToken', accessToken, accessTokenOptions)
    .cookie('refreshToken', refreshToken, refreshTokenOptions)
    .json({
      success: true,
      message,
      data: {
        accessToken,
        refreshToken,
        ...extraData
      }
    });
};

// Generate a unique username (3-30 chars) from email or display name for OAuth sign-ups
const generateUniqueUsername = async (email, fullName) => {
  const rawBase = (fullName || email.split('@')[0] || 'traveler')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');

  let base = rawBase.slice(0, 22);
  if (base.length < 3) {
    base = `${base}user`.slice(0, 10);
  }

  let candidate = base;
  let attempts = 0;
  while (await User.exists({ username: candidate })) {
    attempts += 1;
    const suffix = Math.floor(1000 + Math.random() * 9000);
    candidate = `${base.slice(0, 24)}_${suffix}`;
    if (attempts > 10) {
      candidate = `user_${Date.now().toString().slice(-8)}`;
    }
  }

  return candidate;
};

// Strip sensitive fields before returning user object in auth responses
const formatAuthUser = (user) => ({
  _id: user._id,
  username: user.username,
  email: user.email,
  fullName: user.fullName,
  accountType: user.accountType,
  authProvider: user.authProvider,
  profilePicture: user.profilePicture,
  isVerified: user.isVerified,
  isEmailVerified: user.isEmailVerified
});

// Register user (Sends Verification OTP)
exports.register = async (req, res, next) => {
  try {
    const { username, email, password, fullName, accountType } = req.body;

    if (!username || !email || !password || !fullName) {
      return res.status(400).json({
        success: false,
        message: 'Please fill in all required fields'
      });
    }

    const normalizedEmail = email.toLowerCase().trim();
    const normalizedUsername = username.trim();

    // Check if user already exists
    let user = await User.findOne({
      $or: [{ email: normalizedEmail }, { username: normalizedUsername }]
    });

    if (user) {
      // If user exists and is already email verified
      if (user.isEmailVerified) {
        return res.status(400).json({
          success: false,
          message: 'User already exists with this email or username'
        });
      }

      // If user exists but email is NOT verified, update their info and re-send verification OTP
      const otp = Math.floor(100000 + Math.random() * 900000).toString();
      user.username = normalizedUsername;
      user.email = normalizedEmail;
      user.password = password;
      user.fullName = fullName;
      user.accountType = accountType || 'personal';
      user.emailVerificationOTP = otp;
      user.emailVerificationOTPExpire = new Date(Date.now() + 2 * 60 * 1000);
      await user.save();

      dispatchOtpEmail({
        email: user.email,
        subject: 'Vagabond - Verify Your Email Address',
        otp,
        type: 'VERIFICATION'
      });

      return res.status(200).json({
        success: true,
        message: 'Registration successful! OTP code sent to your email address.',
        data: null
      });
    }

    // Generate 6-digit OTP code for new user
    const otp = Math.floor(100000 + Math.random() * 900000).toString();

    user = await User.create({
      username: normalizedUsername,
      email: normalizedEmail,
      password,
      fullName,
      accountType: accountType || 'personal',
      isEmailVerified: false,
      emailVerificationOTP: otp,
      emailVerificationOTPExpire: new Date(Date.now() + 2 * 60 * 1000)
    });

    dispatchOtpEmail({
      email: user.email,
      subject: 'Vagabond - Verify Your Email Address',
      otp,
      type: 'VERIFICATION'
    });

    res.status(201).json({
      success: true,
      message: 'Registration successful! OTP code sent to your email address.',
      data: null
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Verify Registration Email OTP
exports.verifyEmailOTP = async (req, res) => {
  try {
    const { email, otp } = req.body;

    if (!email || !otp) {
      return res.status(400).json({
        success: false,
        message: 'Please provide email and verification OTP code'
      });
    }

    const user = await User.findOne({
      email: email.toLowerCase().trim(),
      emailVerificationOTP: otp,
      emailVerificationOTPExpire: { $gt: Date.now() }
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired verification OTP code'
      });
    }

    user.isEmailVerified = true;
    user.emailVerificationOTP = undefined;
    user.emailVerificationOTPExpire = undefined;
    await user.save();

    res.status(200).json({
      success: true,
      message: 'OTP verified successfully',
      data: null
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Resend Registration Email OTP
exports.resendEmailOTP = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        success: false,
        message: 'Please provide your email address'
      });
    }

    const user = await User.findOne({ email: email.toLowerCase().trim() });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User account not found'
      });
    }

    if (user.isEmailVerified) {
      return res.status(400).json({
        success: false,
        message: 'Email address is already verified. Please log in.'
      });
    }

    const otp = Math.floor(100000 + Math.random() * 900000).toString();

    user.emailVerificationOTP = otp;
    user.emailVerificationOTPExpire = new Date(Date.now() + 2 * 60 * 1000);
    await user.save({ validateBeforeSave: false });

    dispatchOtpEmail({
      email: user.email,
      subject: 'Vagabond - Verify Your Email Address',
      otp,
      type: 'VERIFICATION'
    });

    res.status(200).json({
      success: true,
      message: 'Verification OTP resent to your email address',
      data: process.env.NODE_ENV !== 'production' ? { otp } : null
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Login user
exports.login = async (req, res, next) => {
  try {
    const { emailOrUsername, password } = req.body;

    if (!emailOrUsername || !password) {
      return res.status(400).json({
        success: false,
        message: 'Please provide email/username and password'
      });
    }

    const query = emailOrUsername.includes('@')
      ? { email: emailOrUsername.toLowerCase().trim() }
      : { username: emailOrUsername.trim() };

    const user = await User.findOne(query).select('+password');

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email/username or password'
      });
    }

    if (!user.password) {
      return res.status(401).json({
        success: false,
        message: 'This account uses Google Sign-In. Please continue with Google or reset your password to set one.'
      });
    }

    const isPasswordMatched = await user.comparePassword(password);

    if (!isPasswordMatched) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email/username or password'
      });
    }

    // Check if email is verified
    if (!user.isEmailVerified) {
      // Auto-generate fresh 6-digit verification OTP
      const otp = Math.floor(100000 + Math.random() * 900000).toString();
      user.emailVerificationOTP = otp;
      user.emailVerificationOTPExpire = new Date(Date.now() + 2 * 60 * 1000);
      await user.save({ validateBeforeSave: false });

      dispatchOtpEmail({
        email: user.email,
        subject: 'Vagabond - Verify Your Email Address',
        otp,
        type: 'VERIFICATION'
      });

      return res.status(403).json({
        success: false,
        message: 'Your email address is not verified. A fresh OTP code has been sent to your email.',
        requiresVerification: true,
        email: user.email
      });
    }

    await sendTokens(user, 200, res);
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Google OAuth Login / Auto-Register
exports.googleLogin = async (req, res) => {
  try {
    const { idToken, accessToken, accountType, fcmToken } = req.body || {};

    if (!idToken && !accessToken) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a Google idToken or accessToken'
      });
    }

    const googleUser = await verifyGoogleToken({ idToken, accessToken });

    // Look up by Google sub first, then fall back to verified email to seamlessly link accounts
    let user = await User.findOne({
      $or: [{ googleId: googleUser.googleId }, { email: googleUser.email }]
    });

    if (user) {
      let needsSave = false;

      if (!user.googleId) {
        user.googleId = googleUser.googleId;
        needsSave = true;
      }

      if (!user.isEmailVerified) {
        user.isEmailVerified = true;
        needsSave = true;
      }

      // Only populate avatar from Google if user doesn't already have a custom uploaded picture
      const hasCustomAvatar =
        user.profilePicture?.public_id ||
        (user.profilePicture?.url && !user.profilePicture.url.includes('ui-avatars.com'));

      if (!hasCustomAvatar && googleUser.picture) {
        user.profilePicture = { url: googleUser.picture };
        needsSave = true;
      }

      if (fcmToken && user.fcmToken !== fcmToken) {
        user.fcmToken = fcmToken;
        needsSave = true;
      }

      if (needsSave) {
        await user.save();
      }

      return await sendTokens(user, 200, res, 'Google login successful', {
        isNewUser: false,
        user: formatAuthUser(user)
      });
    }

    // First-time Google user: auto-create account without separate registration
    const username = await generateUniqueUsername(googleUser.email, googleUser.name);
    const fullName = googleUser.name?.trim() || username;
    const validAccountType = accountType === 'business' ? 'business' : 'personal';

    user = await User.create({
      username,
      email: googleUser.email,
      fullName,
      authProvider: 'google',
      googleId: googleUser.googleId,
      isEmailVerified: true,
      accountType: validAccountType,
      profilePicture: googleUser.picture ? { url: googleUser.picture } : { url: '' },
      ...(fcmToken ? { fcmToken } : {})
    });

    return await sendTokens(user, 201, res, 'Account created and logged in with Google', {
      isNewUser: true,
      user: formatAuthUser(user)
    });
  } catch (error) {
    const statusCode = error.statusCode || 500;
    return res.status(statusCode).json({
      success: false,
      message: error.message
    });
  }
};

// Refresh token
exports.refreshToken = async (req, res, next) => {
  try {
    const refreshToken = req.cookies.refreshToken || req.body.refreshToken || req.headers['x-refresh-token'];

    if (!refreshToken) {
      return res.status(401).json({
        success: false,
        message: 'Refresh Token is required'
      });
    }

    const jwt = require('jsonwebtoken');
    const decoded = jwt.verify(
      refreshToken,
      process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET
    );

    const user = await User.findById(decoded.id);

    if (!user || user.refreshToken !== refreshToken) {
      return res.status(401).json({
        success: false,
        message: 'Invalid Refresh Token'
      });
    }

    const newAccessToken = user.getAccessToken();

    res.status(200).json({
      success: true,
      message: 'Access Token refreshed successfully',
      data: {
        accessToken: newAccessToken
      }
    });
  } catch (error) {
    res.status(401).json({
      success: false,
      message: 'Invalid or expired Refresh Token'
    });
  }
};

// Logout user
exports.logout = async (req, res, next) => {
  try {
    // Clear refresh token from database
    await User.findByIdAndUpdate(req.user.id, { refreshToken: null });

    res
      .cookie('accessToken', null, {
        expires: new Date(Date.now()),
        httpOnly: true
      })
      .cookie('refreshToken', null, {
        expires: new Date(Date.now()),
        httpOnly: true
      })
      .status(200)
      .json({
        success: true,
        message: 'Logged out successfully',
        data: null
      });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Get current user
exports.getMe = async (req, res, next) => {
  try {
    const user = await User.findById(req.user.id);

    res.status(200).json({
      success: true,
      message: 'User profile retrieved successfully',
      data: {
        user
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Update FCM token
exports.updateFCMToken = async (req, res, next) => {
  try {
    const { fcmToken } = req.body;

    await User.findByIdAndUpdate(req.user.id, { fcmToken });

    res.status(200).json({
      success: true,
      message: 'FCM token updated successfully',
      data: null
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Forgot Password - Send OTP
exports.forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        success: false,
        message: 'Please provide your registered email address'
      });
    }

    const user = await User.findOne({ email: email.toLowerCase().trim() });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'No account found with this email address'
      });
    }

    // Generate 6-digit OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();

    user.resetPasswordOTP = otp;
    user.resetPasswordOTPExpire = new Date(Date.now() + 2 * 60 * 1000); // 10 minutes expiry
    await user.save({ validateBeforeSave: false });

    dispatchOtpEmail({
      email: user.email,
      subject: 'Vagabond - Password Reset OTP',
      otp,
      type: 'RESET'
    });

    res.status(200).json({
      success: true,
      message: 'Verification OTP sent to your email address',
      data: process.env.NODE_ENV !== 'production' ? { otp } : null
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Verify OTP
exports.verifyOTP = async (req, res) => {
  try {
    const { email, otp } = req.body;

    if (!email || !otp) {
      return res.status(400).json({
        success: false,
        message: 'Email and OTP are required'
      });
    }

    const user = await User.findOne({
      email: email.toLowerCase().trim(),
      resetPasswordOTP: otp,
      resetPasswordOTPExpire: { $gt: Date.now() }
    });

    if (!user) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired OTP code'
      });
    }

    res.status(200).json({
      success: true,
      message: 'OTP verified successfully',
      data: null
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Reset Password
exports.resetPassword = async (req, res) => {
  try {
    const { email, otp, newPassword } = req.body;

    if (!email || !otp || !newPassword) {
      return res.status(400).json({
        success: false,
        message: 'Please provide email, OTP, and new password'
      });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 6 characters long'
      });
    }

    const user = await User.findOne({
      email: email.toLowerCase().trim(),
      resetPasswordOTP: otp,
      resetPasswordOTPExpire: { $gt: Date.now() }
    }).select('+password');

    if (!user) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired OTP code. Please request a new code.'
      });
    }

    // Set new password
    user.password = newPassword;
    user.resetPasswordOTP = undefined;
    user.resetPasswordOTPExpire = undefined;

    await user.save();

    res.status(200).json({
      success: true,
      message: 'Password reset successfully! Please log in with your new password.',
      data: null
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};