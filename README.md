# Ultimatch — Web Edition (Solitaire & Pass & Play)

A web-based implementation of the **Ultimatch** card game (originally designed by Anne-Marie De Witt & Justin De Witt, published by Fireside Games), featuring **Solitaire Mode** and **2–5 Player Pass & Play Cooperative Mode**.

## Play Online

Published via GitHub Pages at: **https://jasonrussell004.github.io/Ultimatch/**

## Game Modes & Rules

- **Deck:** 48 unique cards — 6 colors (Red, Orange, Yellow, Green, Blue, Purple) numbered 1–8.
- **Solitaire (1 Player):** 5-row pyramid (15 cards), 13-card starting hand, 20-card draw pile. No alta-hand, trading, or passing; keep both Ultimatch reward cards in hand.
- **Pass & Play (2–5 Players Cooperative):**
  - **Pyramid & Hands:** 5 rows (15 cards) for 2–3 players (6 or 4 cards each); 6 rows (21 cards) for 4–5 players (5 or 4 cards each).
  - **Alta-Hand Setup:** Each player secretly donates 1 card facedown (+1 from draw pile in 2–3p). All reveal faceup and stay shared; highest numerical donor goes first (ties broken clockwise from dealer's left).
  - **Silent Trading:** Teammates may secretly place 1 facedown offer card (behind the built-in privacy handoff) and the active player swaps 1 card without peeking. Empty-handed players can still be given a card.
  - **Matching & Passing:** Match using 1 or 2 cards from your hand and/or the shared alta-hand. If you have no hand-involved match (or only alta-only matches), you may pass and draw 1 card. If all players pass consecutively, the team loses.
  - **★ ULTIMATCH!** Match both number (add/subtract) and color (same color pair or additive primary mix) to draw 2 cards — choose 1 for your hand and 1 faceup for the alta-hand.
  - **Official Difficulty Modifiers:** +1/+2 starting alta-hand cards, 2 trades per turn, remove 1 starting alta-hand card, or keep both Ultimatch cards in hand.

## Development & Testing

No build step is required — the app runs directly as static HTML, CSS, and ES modules.

```bash
# Run rule-engine unit tests
npm test

# Serve locally
python3 -m http.server 8080
```
