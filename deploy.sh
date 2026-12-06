#!/bin/bash

# Gameeer - Deploy Script
# 构建项目并部署到 Obsidian 插件目录

set -e

VAULT_NAME="MindCraft"
VAULT_PATH="$("$(dirname "$0")/scripts/vault-path.sh" "$VAULT_NAME")"
PLUGIN_DIR="$VAULT_PATH/.obsidian/plugins/gameeer"

echo "📦 Building Gameeer..."
npm run build

echo ""
echo "📤 Syncing to Obsidian..."
mkdir -p "$PLUGIN_DIR"
cp dist/main.js "$PLUGIN_DIR/"
cp manifest.json "$PLUGIN_DIR/"
cp styles.css "$PLUGIN_DIR/"

echo ""
echo "✅ Build & Sync complete!"
echo "📍 Installed to: $PLUGIN_DIR"
echo ""
echo "💡 Tip: Reload the plugin in Obsidian (obsidian vault=\"$VAULT_NAME\" plugin:reload id=gameeer)"
