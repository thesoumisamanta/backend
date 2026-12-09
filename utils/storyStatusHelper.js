const Story = require('../models/story.js');
const User = require('../models/user.js');

/**
 * Computes active-story visibility and viewed state for a set of user IDs
 * from the perspective of viewerId. Public accounts (!isPrivate), the owner,
 * and approved followers can see active story status.
 */
async function getStoryStatusMap(userIds, viewerId) {
  const uniqueIds = [...new Set(
    (userIds || [])
      .map(id => (id ? id.toString() : ''))
      .filter(Boolean)
  )];

  const statusMap = {};
  if (uniqueIds.length === 0) return statusMap;

  const viewerIdStr = viewerId ? viewerId.toString() : '';

  const activeStories = await Story.find({
    user: { $in: uniqueIds },
    expiresAt: { $gt: new Date() }
  }).select('user viewers');

  if (activeStories.length === 0) {
    return statusMap;
  }

  const storyOwnerIds = [...new Set(activeStories.map(s => s.user.toString()))];
  const owners = await User.find({ _id: { $in: storyOwnerIds } })
    .select('isPrivate followers');

  const accessibleSet = new Set();
  for (const owner of owners) {
    const ownerId = owner._id.toString();
    const isSelf = viewerIdStr && ownerId === viewerIdStr;
    const isFollower = Boolean(
      viewerIdStr &&
      Array.isArray(owner.followers) &&
      owner.followers.some(f => f.toString() === viewerIdStr)
    );
    if (!owner.isPrivate || isSelf || isFollower) {
      accessibleSet.add(ownerId);
    }
  }

  const storiesByUser = new Map();
  for (const story of activeStories) {
    const ownerId = story.user.toString();
    if (!accessibleSet.has(ownerId)) continue;
    if (!storiesByUser.has(ownerId)) {
      storiesByUser.set(ownerId, []);
    }
    storiesByUser.get(ownerId).push(story);
  }

  for (const [ownerId, userStories] of storiesByUser.entries()) {
    const hasUnviewedStory = userStories.some(story => {
      if (!viewerIdStr) return true;
      return !story.viewers.some(v => v.user && v.user.toString() === viewerIdStr);
    });
    statusMap[ownerId] = {
      hasActiveStory: true,
      hasUnviewedStory
    };
  }

  return statusMap;
}

/**
 * Converts Mongoose user documents to plain objects (if needed) and attaches
 * hasActiveStory / hasUnviewedStory flags for the given viewerId.
 */
async function attachStoryStatusToUsers(users, viewerId) {
  const list = Array.isArray(users) ? users : [];
  const plainUsers = list.map(u => (u && u.toObject ? u.toObject() : { ...u }));
  const statusMap = await getStoryStatusMap(
    plainUsers.map(u => u && (u._id || u.id)).filter(Boolean),
    viewerId
  );

  return plainUsers.map(u => {
    const uid = u && (u._id || u.id) ? (u._id || u.id).toString() : '';
    const status = statusMap[uid] || { hasActiveStory: false, hasUnviewedStory: false };
    return {
      ...u,
      hasActiveStory: status.hasActiveStory,
      hasUnviewedStory: status.hasUnviewedStory
    };
  });
}

module.exports = {
  getStoryStatusMap,
  attachStoryStatusToUsers
};
