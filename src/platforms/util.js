const config = require('../config');

// Public URL that Meta's servers download media from.
const mediaUrl = (m) => `${config.publicUrl}/media/${encodeURIComponent(m.filename)}`;

module.exports = { mediaUrl };
