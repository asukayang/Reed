const { defineConfig } = require('eslint/config');
const expo = require('eslint-config-expo/flat');
module.exports = defineConfig([expo, { ignores: ['output/**','dist/**','public/**','src-tauri/**','tools/validation/**','docs/**'] }]);
