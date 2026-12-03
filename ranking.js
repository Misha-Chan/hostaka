'use strict';

// Lightweight, x-algorithm-inspired ranking weights.
//
// x-algorithm combines predicted actions with weights, then applies author
// diversity, an out-of-network discount, and a new-author boost. We do not
// have an ML action-prediction model, so this file maps the signals Hostaka
// actually has (reactions, comments, saves, follows, recency, reports) to a
// deterministic score.
//
// The numbers are relative weights, not probabilities. Tune them here without
// touching the SQL in database.js.
const RANKING = {
  post: {
    // Engagement weights.
    reactionWeight: 1.0,
    commentWeight: 2.5,
    saveWeight: 4.0,
    engagementSaturation: 10.0,
    engagementShare: 0.60,
    freshnessShare: 0.40,

    // Audience / network signals.
    followedAuthorBoost: 1.35,
    followedPageBoost: 1.20,
    outOfNetworkDiscount: 0.82,

    // Recency half-life in hours.
    halfLifeHours: 48,

    // New-author boost (proxy for x-algorithm's impressions threshold).
    newAuthorDays: 30,
    newAuthorBoost: 1.12,

    // Negative / quality signals.
    pendingReportPenalty: 0.25,
    mediaBoost: 1.03,

    // Repeated-author decay after the first post from an author.
    diversityDecay: 0.78,
    diversityFloor: 0.55,

    // Deterministic jitter (total width, so 0.30 = ±15%) applied when the
    // client sends a per-refresh seed. Keeps pagination stable within one feed
    // session but varies the order between refreshes instead of freezing it.
    refreshJitter: 0.30,

    // Shuffle this many top-ranked posts on each fresh feed load. Without
    // this, the very best post can stay first forever even when the rest of
    // the list varies. The pool is still the highest-ranked content.
    rotationSize: 5,
  },

  reel: {
    // Saves and comments are stronger intent signals for short video.
    reactionWeight: 1.0,
    commentWeight: 1.5,
    saveWeight: 5.0,
    engagementSaturation: 8.0,
    engagementShare: 0.60,
    freshnessShare: 0.40,

    followedAuthorBoost: 1.50,
    followedPageBoost: 1.35,
    outOfNetworkDiscount: 0.78,

    // Reels move faster than the main feed.
    halfLifeHours: 36,

    newAuthorDays: 14,
    newAuthorBoost: 1.08,

    pendingReportPenalty: 0.20,
    mediaBoost: 1.0,

    // Stronger diversity for an endless vertical feed.
    diversityDecay: 0.72,
    diversityFloor: 0.45,

    // Reels get a slightly wider refresh variation so the vertical feed also
    // feels fresh between sessions.
    refreshJitter: 0.35,
    rotationSize: 5,
  },
};

function getRanking(kind) {
  return RANKING[kind] || RANKING.post;
}

module.exports = { RANKING, getRanking };
