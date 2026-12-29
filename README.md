# Ultimatch — Solitaire Web Edition

A web-based implementation of the **Ultimatch** card game (originally designed by Anne-Marie De Witt & Justin De Witt, published by Fireside Games), starting with **Solitaire Mode** and architected to support 2–5 player cooperative mode later.

## Play Online

Published via GitHub Pages at: **https://jasonrussell004.github.io/Ultimatch/**

## Solitaire Rules Summary

- **Deck:** 48 unique cards — 6 colors (Red, Orange, Yellow, Green, Blue, Purple) numbered 1–8.
- **Setup:** 5-row overlapping pyramid (15 cards, bottom row faceup), 13-card starting hand, 20-card draw pile. No alta-hand, trading, or passing in solo mode.
- **Making a Match:** Select 1 or 2 cards from your hand and a faceup pyramid card:
  - **1 card:** Same number **or** same color.
  - **2 cards:** Numbers add to the target, numbers subtract to the target, **or** two primary colors mix additively to create a secondary color (`Red + Yellow = Orange`, `Yellow + Blue = Green`, `Red + Blue = Purple`).
- **★ ULTIMATCH!** Match **both** the number (addition or subtraction) **and** the color (two cards of the target's color, or two primary colors mixing to the target's secondary color) to draw **2 cards** into your hand. If the draw pile empties, the discard pile is automatically reshuffled.
- **Win / Loss:** Clear all 15 cards from the pyramid to win. If no valid match remains, the game ends in a loss.

## Development & Testing

No build step is required — the app runs directly as static HTML, CSS, and ES modules.

```bash
# Run rule-engine unit tests
npm test

# Serve locally
python3 -m http.server 8080
```
