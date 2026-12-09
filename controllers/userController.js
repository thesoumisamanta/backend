const User = require('../models/user.js');
const Post = require('../models/post.js');
const Notification = require('../models/notification.js');
const { uploadImage, deleteFile } = require('../utils/cloudinary');
const { createNotification } = require('../utils/notificationHelper');
const { getStoryStatusMap, attachStoryStatusToUsers } = require('../utils/storyStatusHelper');

const sortVisitedPlaces = (places = []) => {
  return [...places].sort((a, b) => {
    const timeA = new Date(a.visitedAt || 0).getTime();
    const timeB = new Date(b.visitedAt || 0).getTime();
    if (timeA !== timeB) return timeA - timeB;
    return new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime();
  });
};

const parseVisitedPlaceInput = (body = {}) => {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    return { error: 'Place name is required' };
  }

  const latitude = Number(body.latitude);
  const longitude = Number(body.longitude);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    return { error: 'Latitude must be a valid number between -90 and 90' };
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    return { error: 'Longitude must be a valid number between -180 and 180' };
  }

  const visitedDate = body.visitedAt ? new Date(body.visitedAt) : null;
  if (!visitedDate || Number.isNaN(visitedDate.getTime())) {
    return { error: 'A valid visit date (visitedAt) is required' };
  }

  const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 300) : '';
  return {
    value: {
      name: name.slice(0, 150),
      latitude,
      longitude,
      visitedAt: visitedDate,
      notes
    }
  };
};

// Get user profile
exports.getUserProfile = async (req, res) => {
  try {
    const user = await User.findById(req.params.id)
      .select('-password')
      .populate('followers', 'username fullName profilePicture accountType isVerified')
      .populate('following', 'username fullName profilePicture accountType isVerified');

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    // Check if current user is following this user
    const isFollowing = user.followers.some(
      follower => follower._id.toString() === req.user.id
    );

    // Check if this user is already following the current user
    const isFollowedBy = user.following.some(
      followedUser => followedUser && followedUser._id && followedUser._id.toString() === req.user.id
    );

    // Compute distinct areas visited from posts + explicit visitedPlaces
    const rawLocations = await Post.distinct('location', {
      user: user._id,
      location: { $exists: true, $ne: '' }
    });
    const isOwner = user._id.toString() === req.user.id;
    const canViewVisitedPlaces = !user.isPrivate || isOwner || isFollowing;
    const visitedPlaces = canViewVisitedPlaces
      ? sortVisitedPlaces(user.visitedPlaces || [])
      : [];

    const uniqueAreas = new Set([
      ...rawLocations.map(loc => String(loc).trim().toLowerCase()).filter(Boolean),
      ...visitedPlaces.map(p => String(p.name || '').trim().toLowerCase()).filter(Boolean)
    ]);
    const areasVisitedCount = uniqueAreas.size;

    // Compute mutual followers between logged-in user's following list and target user's followers
    let mutualFollowers = [];
    let mutualFollowersCount = 0;

    if (user._id.toString() !== req.user.id) {
      const currentUser = await User.findById(req.user.id).select('following');
      const followingSet = new Set(
        (currentUser?.following || []).map(id => id.toString())
      );

      const allMutuals = user.followers.filter(
        follower =>
          follower &&
          follower._id &&
          follower._id.toString() !== req.user.id &&
          followingSet.has(follower._id.toString())
      );

      mutualFollowersCount = allMutuals.length;
      mutualFollowers = allMutuals.slice(0, 2).map(follower => ({
        _id: follower._id,
        username: follower.username,
        fullName: follower.fullName,
        profilePicture: follower.profilePicture,
        accountType: follower.accountType || 'personal',
        isVerified: Boolean(follower.isVerified)
      }));
    }

    const storyStatusMap = await getStoryStatusMap([user._id], req.user.id);
    const storyStatus = storyStatusMap[user._id.toString()] || {
      hasActiveStory: false,
      hasUnviewedStory: false
    };

    res.status(200).json({
      success: true,
      message: 'User profile retrieved successfully',
      data: {
        user,
        isFollowing,
        isFollowedBy,
        hasActiveStory: storyStatus.hasActiveStory,
        hasUnviewedStory: storyStatus.hasUnviewedStory,
        areasVisitedCount,
        visitedPlaces,
        mutualFollowersCount,
        mutualFollowers
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};


// Get logged-in user's visited places (sorted chronologically)
exports.getMyVisitedPlaces = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('visitedPlaces');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.status(200).json({
      success: true,
      message: 'Visited places retrieved successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces || [])
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Add a visited place for the logged-in user
exports.addVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    user.visitedPlaces.push(parsed.value);
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(201).json({
      success: true,
      message: 'Visited place added successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update an existing visited place
exports.updateVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    place.name = parsed.value.name;
    place.latitude = parsed.value.latitude;
    place.longitude = parsed.value.longitude;
    place.visitedAt = parsed.value.visitedAt;
    place.notes = parsed.value.notes;

    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place updated successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Delete a visited place
exports.deleteVisitedPlace = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    user.visitedPlaces.pull({ _id: req.params.placeId });
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place removed successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update user profile
exports.updateProfile = async (req, res) => {
  try {
    const updateData = {};

    if (req.body.fullName !== undefined) {
      const trimmedFullName = String(req.body.fullName).trim();
      if (!trimmedFullName) {
        return res.status(400).json({
          success: false,
          message: 'Full name cannot be empty'
        });
      }
      updateData.fullName = trimmedFullName;
    }

    if (req.body.bio !== undefined) {
      updateData.bio = String(req.body.bio).trim();
    }

    if (req.body.location !== undefined) {
      updateData.location = String(req.body.location).trim();
    }

    if (req.body.website !== undefined) {
      updateData.website = String(req.body.website).trim();
    }

    if (req.body.businessEmail !== undefined) {
      updateData.businessEmail = String(req.body.businessEmail).trim();
    }

    if (req.body.isPrivate !== undefined) {
      if (typeof req.body.isPrivate === 'boolean') {
        updateData.isPrivate = req.body.isPrivate;
      } else {
        updateData.isPrivate = String(req.body.isPrivate).toLowerCase() === 'true';
      }
    }

    const hasProfilePicture = Boolean(req.files && req.files.profilePicture && req.files.profilePicture[0]);
    const hasCoverPhoto = Boolean(req.files && req.files.coverPhoto && req.files.coverPhoto[0]);

    if (hasProfilePicture || hasCoverPhoto) {
      const existingUser = await User.findById(req.user.id);
      if (!existingUser) {
        return res.status(404).json({
          success: false,
          message: 'User not found'
        });
      }

      if (hasProfilePicture) {
        if (existingUser.profilePicture && existingUser.profilePicture.public_id) {
          await deleteFile(existingUser.profilePicture.public_id);
        }

        const result = await uploadImage(
          req.files.profilePicture[0].buffer,
          'travel-diary/profiles'
        );
        updateData.profilePicture = result;
      }

      if (hasCoverPhoto) {
        if (existingUser.coverPhoto && existingUser.coverPhoto.public_id) {
          await deleteFile(existingUser.coverPhoto.public_id);
        }

        const result = await uploadImage(
          req.files.coverPhoto[0].buffer,
          'travel-diary/covers'
        );
        updateData.coverPhoto = result;
      }
    }

    const user = await User.findByIdAndUpdate(
      req.user.id,
      updateData,
      { new: true, runValidators: true }
    ).select('-password -refreshToken');

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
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


// Get logged-in user's visited places (sorted chronologically)
exports.getMyVisitedPlaces = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('visitedPlaces');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.status(200).json({
      success: true,
      message: 'Visited places retrieved successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces || [])
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Add a visited place for the logged-in user
exports.addVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    user.visitedPlaces.push(parsed.value);
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(201).json({
      success: true,
      message: 'Visited place added successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update an existing visited place
exports.updateVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    place.name = parsed.value.name;
    place.latitude = parsed.value.latitude;
    place.longitude = parsed.value.longitude;
    place.visitedAt = parsed.value.visitedAt;
    place.notes = parsed.value.notes;

    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place updated successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Delete a visited place
exports.deleteVisitedPlace = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    user.visitedPlaces.pull({ _id: req.params.placeId });
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place removed successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Follow/Unfollow user
exports.followUnfollowUser = async (req, res) => {
  try {
    const userToFollow = await User.findById(req.params.id);
    const currentUser = await User.findById(req.user.id);

    if (!userToFollow) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    if (userToFollow._id.toString() === currentUser._id.toString()) {
      return res.status(400).json({
        success: false,
        message: 'You cannot follow yourself'
      });
    }

    // Business accounts cannot follow anyone
    if (currentUser.accountType === 'business') {
      return res.status(400).json({
        success: false,
        message: 'Business accounts cannot follow users'
      });
    }

    const isFollowing = currentUser.following.includes(userToFollow._id);

    if (isFollowing) {
      // Unfollow
      currentUser.following.pull(userToFollow._id);
      currentUser.followingCount -= 1;
      userToFollow.followers.pull(currentUser._id);
      userToFollow.followersCount -= 1;

      await currentUser.save();
      await userToFollow.save();

      res.status(200).json({
        success: true,
        message: 'User unfollowed successfully',
        data: {
          isFollowing: false
        }
      });
    } else {
      // Follow
      currentUser.following.push(userToFollow._id);
      currentUser.followingCount += 1;
      userToFollow.followers.push(currentUser._id);
      userToFollow.followersCount += 1;

      await currentUser.save();
      await userToFollow.save();

      // FIX 2: Use createNotification — handles DB + socket + FCM in one call
      createNotification({
        recipientId: userToFollow._id,
        senderId: currentUser._id,
        type: 'follow',
        message: `${currentUser.username} started following you`,
        fcmTitle: 'New Follower',
        fcmBody: `${currentUser.username} started following you`,
        fcmData: { userId: currentUser._id.toString() }
      });

      res.status(200).json({
        success: true,
        message: 'User followed successfully',
        data: {
          isFollowing: true
        }
      });
    }
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};


// Get logged-in user's visited places (sorted chronologically)
exports.getMyVisitedPlaces = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('visitedPlaces');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.status(200).json({
      success: true,
      message: 'Visited places retrieved successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces || [])
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Add a visited place for the logged-in user
exports.addVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    user.visitedPlaces.push(parsed.value);
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(201).json({
      success: true,
      message: 'Visited place added successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update an existing visited place
exports.updateVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    place.name = parsed.value.name;
    place.latitude = parsed.value.latitude;
    place.longitude = parsed.value.longitude;
    place.visitedAt = parsed.value.visitedAt;
    place.notes = parsed.value.notes;

    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place updated successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Delete a visited place
exports.deleteVisitedPlace = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    user.visitedPlaces.pull({ _id: req.params.placeId });
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place removed successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Search users
exports.searchUsers = async (req, res) => {
  try {
    const { query } = req.query;

    if (!query) {
      return res.status(400).json({
        success: false,
        message: 'Search query is required'
      });
    }

    const users = await User.find({
      $or: [
        { username: { $regex: query, $options: 'i' } },
        { fullName: { $regex: query, $options: 'i' } }
      ]
    })
      .select('username fullName profilePicture accountType isVerified')
      .limit(20);

    const usersWithStoryStatus = await attachStoryStatusToUsers(users, req.user.id);

    res.status(200).json({
      success: true,
      message: 'Users retrieved successfully',
      data: {
        users: usersWithStoryStatus
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};


// Get logged-in user's visited places (sorted chronologically)
exports.getMyVisitedPlaces = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('visitedPlaces');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.status(200).json({
      success: true,
      message: 'Visited places retrieved successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces || [])
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Add a visited place for the logged-in user
exports.addVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    user.visitedPlaces.push(parsed.value);
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(201).json({
      success: true,
      message: 'Visited place added successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update an existing visited place
exports.updateVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    place.name = parsed.value.name;
    place.latitude = parsed.value.latitude;
    place.longitude = parsed.value.longitude;
    place.visitedAt = parsed.value.visitedAt;
    place.notes = parsed.value.notes;

    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place updated successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Delete a visited place
exports.deleteVisitedPlace = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    user.visitedPlaces.pull({ _id: req.params.placeId });
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place removed successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Get followers
exports.getFollowers = async (req, res) => {
  try {
    const user = await User.findById(req.params.id)
      .populate('followers', 'username fullName profilePicture accountType isVerified');

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    const followersWithStoryStatus = await attachStoryStatusToUsers(user.followers, req.user.id);

    res.status(200).json({
      success: true,
      message: 'Followers retrieved successfully',
      data: {
        followers: followersWithStoryStatus
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};


// Get logged-in user's visited places (sorted chronologically)
exports.getMyVisitedPlaces = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('visitedPlaces');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.status(200).json({
      success: true,
      message: 'Visited places retrieved successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces || [])
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Add a visited place for the logged-in user
exports.addVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    user.visitedPlaces.push(parsed.value);
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(201).json({
      success: true,
      message: 'Visited place added successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update an existing visited place
exports.updateVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    place.name = parsed.value.name;
    place.latitude = parsed.value.latitude;
    place.longitude = parsed.value.longitude;
    place.visitedAt = parsed.value.visitedAt;
    place.notes = parsed.value.notes;

    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place updated successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Delete a visited place
exports.deleteVisitedPlace = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    user.visitedPlaces.pull({ _id: req.params.placeId });
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place removed successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Get following
exports.getFollowing = async (req, res) => {
  try {
    const user = await User.findById(req.params.id)
      .populate('following', 'username fullName profilePicture accountType isVerified');

    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'User not found'
      });
    }

    const followingWithStoryStatus = await attachStoryStatusToUsers(user.following, req.user.id);

    res.status(200).json({
      success: true,
      message: 'Following users retrieved successfully',
      data: {
        following: followingWithStoryStatus
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};


// Get logged-in user's visited places (sorted chronologically)
exports.getMyVisitedPlaces = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('visitedPlaces');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.status(200).json({
      success: true,
      message: 'Visited places retrieved successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces || [])
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Add a visited place for the logged-in user
exports.addVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    user.visitedPlaces.push(parsed.value);
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(201).json({
      success: true,
      message: 'Visited place added successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update an existing visited place
exports.updateVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    place.name = parsed.value.name;
    place.latitude = parsed.value.latitude;
    place.longitude = parsed.value.longitude;
    place.visitedAt = parsed.value.visitedAt;
    place.notes = parsed.value.notes;

    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place updated successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Delete a visited place
exports.deleteVisitedPlace = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    user.visitedPlaces.pull({ _id: req.params.placeId });
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place removed successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Change Password (supports setting an initial password for Google-only accounts)
exports.changePassword = async (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body;

    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'New password must be at least 6 characters long'
      });
    }

    const user = await User.findById(req.user.id).select('+password');

    if (user.password) {
      if (!oldPassword) {
        return res.status(400).json({
          success: false,
          message: 'Please provide both current and new password'
        });
      }

      const isMatch = await user.comparePassword(oldPassword);
      if (!isMatch) {
        return res.status(400).json({
          success: false,
          message: 'Incorrect current password'
        });
      }
    }

    user.password = newPassword;
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Password updated successfully',
      data: null
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};


// Get logged-in user's visited places (sorted chronologically)
exports.getMyVisitedPlaces = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('visitedPlaces');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.status(200).json({
      success: true,
      message: 'Visited places retrieved successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces || [])
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Add a visited place for the logged-in user
exports.addVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    user.visitedPlaces.push(parsed.value);
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(201).json({
      success: true,
      message: 'Visited place added successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update an existing visited place
exports.updateVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    place.name = parsed.value.name;
    place.latitude = parsed.value.latitude;
    place.longitude = parsed.value.longitude;
    place.visitedAt = parsed.value.visitedAt;
    place.notes = parsed.value.notes;

    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place updated successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Delete a visited place
exports.deleteVisitedPlace = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    user.visitedPlaces.pull({ _id: req.params.placeId });
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place removed successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update Account Privacy / Settings
exports.updateAccountSettings = async (req, res) => {
  try {
    const { isPrivate } = req.body;

    const user = await User.findByIdAndUpdate(
      req.user.id,
      { isPrivate },
      { new: true, runValidators: true }
    ).select('-password');

    res.status(200).json({
      success: true,
      message: 'Account settings updated successfully',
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


// Get logged-in user's visited places (sorted chronologically)
exports.getMyVisitedPlaces = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('visitedPlaces');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.status(200).json({
      success: true,
      message: 'Visited places retrieved successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces || [])
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Add a visited place for the logged-in user
exports.addVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    user.visitedPlaces.push(parsed.value);
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(201).json({
      success: true,
      message: 'Visited place added successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update an existing visited place
exports.updateVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    place.name = parsed.value.name;
    place.latitude = parsed.value.latitude;
    place.longitude = parsed.value.longitude;
    place.visitedAt = parsed.value.visitedAt;
    place.notes = parsed.value.notes;

    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place updated successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Delete a visited place
exports.deleteVisitedPlace = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    user.visitedPlaces.pull({ _id: req.params.placeId });
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place removed successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Delete Account (Permanent Account Removal)
exports.deleteAccount = async (req, res) => {
  try {
    const { password, idToken, confirmDelete } = req.body || {};

    const user = await User.findById(req.user.id).select('+password');

    if (user.password) {
      if (!password) {
        return res.status(400).json({
          success: false,
          message: 'Password is required to confirm account deletion'
        });
      }

      const isMatch = await user.comparePassword(password);
      if (!isMatch) {
        return res.status(400).json({
          success: false,
          message: 'Incorrect password. Account deletion failed.'
        });
      }
    } else {
      // Google OAuth account without a local password: verify Google re-auth or explicit confirmation
      if (idToken) {
        const { verifyGoogleToken } = require('../utils/googleAuth');
        const googleUser = await verifyGoogleToken({ idToken });
        if (googleUser.googleId !== user.googleId && googleUser.email !== user.email) {
          return res.status(403).json({
            success: false,
            message: 'Google account does not match this user'
          });
        }
      } else if (confirmDelete !== true) {
        return res.status(400).json({
          success: false,
          message: 'Please provide Google idToken or confirmDelete: true to delete this account'
        });
      }
    }

    const Post = require('../models/post.js');
    const Story = require('../models/story.js');
    const Comment = require('../models/comment.js');

    // 1. Delete user profile picture & cover photo from Cloudinary
    if (user.profilePicture && user.profilePicture.public_id) {
      await deleteFile(user.profilePicture.public_id);
    }
    if (user.coverPhoto && user.coverPhoto.public_id) {
      await deleteFile(user.coverPhoto.public_id);
    }

    // 2. Delete all posts and their Cloudinary media
    const userPosts = await Post.find({ user: user._id });
    for (const post of userPosts) {
      if (post.media && post.media.length > 0) {
        for (const m of post.media) {
          if (m.public_id) await deleteFile(m.public_id);
        }
      }
      await post.deleteOne();
    }

    // 3. Delete user stories
    const userStories = await Story.find({ user: user._id });
    for (const story of userStories) {
      if (story.media && story.media.public_id) {
        await deleteFile(story.media.public_id);
      }
      await story.deleteOne();
    }

    // 4. Delete user comments
    await Comment.deleteMany({ user: user._id });

    // 5. Remove user from followers and following lists of other users
    await User.updateMany(
      { followers: user._id },
      { $pull: { followers: user._id }, $inc: { followersCount: -1 } }
    );
    await User.updateMany(
      { following: user._id },
      { $pull: { following: user._id }, $inc: { followingCount: -1 } }
    );

    // 6. Delete user account
    await user.deleteOne();

    res
      .cookie('accessToken', null, { expires: new Date(Date.now()), httpOnly: true })
      .cookie('refreshToken', null, { expires: new Date(Date.now()), httpOnly: true })
      .status(200)
      .json({
        success: true,
        message: 'Account deleted successfully',
        data: null
      });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
};

// Get logged-in user's visited places (sorted chronologically)
exports.getMyVisitedPlaces = async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('visitedPlaces');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.status(200).json({
      success: true,
      message: 'Visited places retrieved successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces || [])
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Add a visited place for the logged-in user
exports.addVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    user.visitedPlaces.push(parsed.value);
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(201).json({
      success: true,
      message: 'Visited place added successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Update an existing visited place
exports.updateVisitedPlace = async (req, res) => {
  try {
    const parsed = parseVisitedPlaceInput(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, message: parsed.error });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    place.name = parsed.value.name;
    place.latitude = parsed.value.latitude;
    place.longitude = parsed.value.longitude;
    place.visitedAt = parsed.value.visitedAt;
    place.notes = parsed.value.notes;

    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place updated successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Delete a visited place
exports.deleteVisitedPlace = async (req, res) => {
  try {
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const place = user.visitedPlaces.id(req.params.placeId);
    if (!place) {
      return res.status(404).json({ success: false, message: 'Visited place not found' });
    }

    user.visitedPlaces.pull({ _id: req.params.placeId });
    user.visitedPlaces = sortVisitedPlaces(user.visitedPlaces);
    await user.save();

    res.status(200).json({
      success: true,
      message: 'Visited place removed successfully',
      data: {
        visitedPlaces: sortVisitedPlaces(user.visitedPlaces)
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};