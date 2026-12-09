const express = require('express');
const router = express.Router();
const {
  getUserProfile,
  updateProfile,
  followUnfollowUser,
  searchUsers,
  getFollowers,
  getFollowing,
  changePassword,
  updateAccountSettings,
  deleteAccount,
  getMyVisitedPlaces,
  addVisitedPlace,
  updateVisitedPlace,
  deleteVisitedPlace
} = require('../../controllers/userController');
const { isAuthenticated } = require('../../middleware/auth');
const upload = require('../../middleware/multer');

router.get('/profile/:id', isAuthenticated, getUserProfile);
router.put('/profile', isAuthenticated, upload.fields([
  { name: 'profilePicture', maxCount: 1 },
  { name: 'coverPhoto', maxCount: 1 }
]), updateProfile);

router.post('/follow/:id', isAuthenticated, followUnfollowUser);
router.get('/visited-places', isAuthenticated, getMyVisitedPlaces);
router.post('/visited-places', isAuthenticated, addVisitedPlace);
router.put('/visited-places/:placeId', isAuthenticated, updateVisitedPlace);
router.delete('/visited-places/:placeId', isAuthenticated, deleteVisitedPlace);
router.get('/search', isAuthenticated, searchUsers);
router.get('/:id/followers', isAuthenticated, getFollowers);
router.get('/:id/following', isAuthenticated, getFollowing);

// Account Settings & Security Routes
router.put('/change-password', isAuthenticated, changePassword);
router.put('/settings/privacy', isAuthenticated, updateAccountSettings);
router.delete('/account', isAuthenticated, deleteAccount);

module.exports = router;
