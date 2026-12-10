const express = require('express');
const router = express.Router();
const { importGuestData } = require('../controllers/importController');
const { authenticateToken } = require('../middleware/authMiddleware');
const { validateBody, schemas } = require('../middleware/validate');

router.use(authenticateToken);
router.post('/', validateBody(schemas.importGuestData), importGuestData);

module.exports = router;
