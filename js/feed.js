/**
 * KLORIX (window.HMM) — Posts, Dual-Mode Text & Embed Composer (YouTube/Facebook/Vimeo),
 * @Mentions, Tag People, #Hashtags, Official Feed Announcements, Anonymous In-Feed Promos/Videos,
 * 7 Facebook-Style Reactions (Posts & Comments), Sharing, Smart Link Previews & Two-Way Block Filtering.
 * Classic script (works directly via file://, Vercel, and cPanel).
 */
(function (HMM) {
  "use strict";

  var U = HMM.utils;

  async function notifyMentionedAndTaggedUsers(opts) {
    var sender = opts.sender;
    var postId = opts.postId;
    var mentionedUsernames = opts.mentions || [];
    var taggedUsers = opts.taggedUsers || [];
    var contextKind = opts.contextKind || "post"; // 'post' | 'comment'
    var alreadyNotified = new Set([sender.uid]);
    if (opts.excludeUid) alreadyNotified.add(opts.excludeUid);

    // 1. Notify explicitly tagged users
    for (var i = 0; i < taggedUsers.length; i++) {
      var tu = taggedUsers[i];
      if (!tu || !tu.uid || alreadyNotified.has(tu.uid)) continue;
      if (HMM.blocks && HMM.blocks.isEitherBlocked(tu.uid)) continue;
      alreadyNotified.add(tu.uid);
      U.createNotificationRecord({
        recipientId: tu.uid,
        sender: sender,
        type: "tag",
        referenceId: postId,
        message: sender.name + " tagged you in a post.",
      });
    }

    // 2. Resolve @mentioned usernames and notify
    if (mentionedUsernames.length === 0) return;
    var candidates = await U.getMentionCandidates();
    var byUsername = new Map();
    candidates.forEach(function (u) {
      if (u && u.username) byUsername.set(u.username.toLowerCase(), u);
    });

    for (var j = 0; j < mentionedUsernames.length; j++) {
      var uname = String(mentionedUsernames[j] || "").toLowerCase();
      var target = byUsername.get(uname);
      if (!target && HMM.authService && HMM.authService.getUserByUsername) {
        try {
          target = await HMM.authService.getUserByUsername(uname);
        } catch (e) {}
      }
      if (!target || !target.uid || alreadyNotified.has(target.uid)) continue;
      if (HMM.blocks && HMM.blocks.isEitherBlocked(target.uid)) continue;
      alreadyNotified.add(target.uid);
      U.createNotificationRecord({
        recipientId: target.uid,
        sender: sender,
        type: "mention",
        referenceId: postId,
        message:
          contextKind === "comment"
            ? sender.name + " mentioned you in a comment."
            : sender.name + " mentioned you in a post.",
      });
    }
  }

  async function createPost(author, rawText, options) {
    var opts = options || {};
    var postType = opts.postType === "embed" ? "embed" : opts.postType === "image" ? "image" : "text";
    var text = U.sanitizeText(rawText || "", U.LIMITS.POST_TEXT_MAX);

    var embedProvider = "";
    var embedUrl = "";
    var embedAspect = "16:9";
    var imageUrl = "";

    if (postType === "embed") {
      var parsedEmbed = U.parseSafeEmbedInput(opts.embedRaw || opts.embedUrl);
      if (!parsedEmbed) {
        throw new Error("Please paste a valid YouTube, Facebook, or Vimeo embed code or video URL.");
      }
      embedProvider = parsedEmbed.provider;
      embedUrl = parsedEmbed.embedUrl;
      if (parsedEmbed.kind === "post" && opts.fbPostHeightOverride && opts.fbPostHeightOverride >= 420 && opts.fbPostHeightOverride <= 1400) {
        try {
          var eu = new URL(embedUrl);
          eu.searchParams.set("height", String(opts.fbPostHeightOverride));
          embedUrl = eu.toString();
        } catch (e) {}
      }
      var allowedAspects = { "16:9": true, "9:16": true, "4:3": true, "1:1": true };
      embedAspect =
        opts.embedAspectOverride && allowedAspects[opts.embedAspectOverride]
          ? opts.embedAspectOverride
          : parsedEmbed.aspect || "16:9";
    } else if (postType === "image") {
      var parsedImg = U.parseSafeImageUrl(opts.imageUrl);
      if (!parsedImg) {
        throw new Error("Please enter a valid direct image URL (.png, .jpg, .gif, .webp, etc.).");
      }
      imageUrl = parsedImg.url;
    } else if (!text) {
      throw new Error("Post text cannot be empty.");
    }

    var taggedUsers = Array.isArray(opts.taggedUsers)
      ? opts.taggedUsers
          .filter(function (u) { return u && u.uid && u.uid !== author.uid; })
          .slice(0, 10)
          .map(function (u) {
            return {
              uid: String(u.uid),
              name: U.sanitizeText(u.name || "Member", 80),
              username: U.normalizeUsername(u.username || "") || "member",
            };
          })
      : [];

    var mentions = U.extractMentions(text);
    var hashtags = U.extractHashtags(text);

    var postId = U.generateId("post");
    var postDoc = {
      postId: postId,
      authorId: author.uid,
      authorName: author.name,
      authorUsername: author.username,
      authorAvatarUrl: author.avatarUrl || "",
      authorAvatarColor: author.avatarColor || "#006A4E",
      authorRole: U.isOfficialAdminUser(author) ? "admin" : "member",
      postType: postType,
      embedProvider: embedProvider,
      embedUrl: embedUrl,
      embedAspect: embedAspect,
      taggedUsers: taggedUsers,
      mentions: mentions,
      hashtags: hashtags,
      text: text,
      visibility: "public",
      likesCount: 0,
      commentsCount: 0,
      sharesCount: 0,
      createdAt: HMM.serverTimestamp(),
      updatedAt: HMM.serverTimestamp(),
    };
    if (postType === "image" && imageUrl) {
      postDoc.imageUrl = imageUrl;
    }

    await HMM.db.collection("posts").doc(postId).set(postDoc);
    HMM.db
      .collection("users")
      .doc(author.uid)
      .update({ postsCount: HMM.increment(1) })
      .catch(function () {});

    // Fire-and-forget mention & tag notifications
    notifyMentionedAndTaggedUsers({
      sender: author,
      postId: postId,
      mentions: mentions,
      taggedUsers: taggedUsers,
      contextKind: "post",
    });

    return postId;
  }

  async function updatePostText(postId, rawText, postObj) {
    var text = U.sanitizeText(rawText, U.LIMITS.POST_TEXT_MAX);
    var hasMedia =
      postObj &&
      ((postObj.postType === "embed" && postObj.embedUrl) ||
        (postObj.postType === "image" && postObj.imageUrl));
    if (!text && !hasMedia) throw new Error("Post text cannot be empty.");
    await HMM.db.collection("posts").doc(postId).update({
      text: text,
      mentions: U.extractMentions(text),
      hashtags: U.extractHashtags(text),
      updatedAt: HMM.serverTimestamp(),
    });
  }

  async function deletePost(post, isOwnPost) {
    await HMM.db.collection("posts").doc(post.postId).delete();
    if (isOwnPost) {
      HMM.db
        .collection("users")
        .doc(post.authorId)
        .update({ postsCount: HMM.increment(-1) })
        .catch(function () {});
    }
  }

  function subscribeToFeedPosts(pageLimit, onData, onError) {
    var cap = Math.min(pageLimit || 30, 100);
    var activeUnsub = null;
    var fellBack = false;

    function attachFallback() {
      if (fellBack) return;
      fellBack = true;
      activeUnsub = HMM.db
        .collection("posts")
        .where("visibility", "==", "public")
        .limit(cap)
        .onSnapshot(
          function (snap) {
            var posts = snap.docs
              .map(function (d) { return d.data(); })
              .sort(function (a, b) { return U.timestampToMs(b.createdAt) - U.timestampToMs(a.createdAt); });
            onData(posts);
          },
          function (err) {
            console.error("Feed posts fallback listener error:", err);
            if (onError) onError(err);
          }
        );
    }

    // Order by createdAt desc directly so the newest posts ALWAYS load at the top
    activeUnsub = HMM.db
      .collection("posts")
      .orderBy("createdAt", "desc")
      .limit(cap)
      .onSnapshot(
        function (snap) {
          var posts = snap.docs
            .map(function (d) { return d.data(); })
            .filter(function (p) { return p && (!p.visibility || p.visibility === "public"); })
            .sort(function (a, b) { return U.timestampToMs(b.createdAt) - U.timestampToMs(a.createdAt); });
          onData(posts);
        },
        function (err) {
          console.warn("Ordered feed listener fell back:", err);
          if (activeUnsub) {
            try { activeUnsub(); } catch (e) {}
          }
          attachFallback();
        }
      );

    return function () {
      if (activeUnsub) {
        try { activeUnsub(); } catch (e) {}
      }
    };
  }

  async function getUserPosts(uid) {
    if (!uid) return [];
    var docs = [];
    // Strategy 1: Query public posts by authorId (satisfies Firestore security rules for any signed-in viewer)
    try {
      var snapPublic = await HMM.db
        .collection("posts")
        .where("visibility", "==", "public")
        .where("authorId", "==", uid)
        .limit(50)
        .get();
      docs = snapPublic.docs.map(function (d) { return d.data(); });
    } catch (err1) {
      // Strategy 2: Direct authorId query (works for own profile, admin, or updated rules without composite index)
      try {
        var snapDirect = await HMM.db
          .collection("posts")
          .where("authorId", "==", uid)
          .limit(50)
          .get();
        docs = snapDirect.docs.map(function (d) { return d.data(); });
      } catch (err2) {
        // Strategy 3: Fetch public feed batch and filter client-side (guaranteed fallback even without indexes)
        var snapFallback = await HMM.db
          .collection("posts")
          .where("visibility", "==", "public")
          .limit(120)
          .get();
        docs = snapFallback.docs
          .map(function (d) { return d.data(); })
          .filter(function (p) { return p && p.authorId === uid; });
      }
    }
    return docs.sort(function (a, b) {
      return U.timestampToMs(b.createdAt) - U.timestampToMs(a.createdAt);
    });
  }

  function subscribeToAllPostReactions(onData) {
    return HMM.db
      .collection("likes")
      .limit(600)
      .onSnapshot(
        function (snap) {
          var byPost = new Map();
          snap.docs.forEach(function (d) {
            var r = d.data();
            if (!r || !r.postId || !r.userId) return;
            var normalized = {
              likeId: r.likeId || d.id,
              postId: r.postId,
              userId: r.userId,
              reactionType: U.REACTION_MAP[r.reactionType] ? r.reactionType : "like",
              userName: r.userName || "KLORIX Member",
              userUsername: r.userUsername || "",
              userAvatarUrl: r.userAvatarUrl || "",
              userAvatarColor: r.userAvatarColor || "#006A4E",
              userRole: r.userRole || "member",
              createdAt: r.createdAt,
            };
            if (!byPost.has(r.postId)) byPost.set(r.postId, []);
            byPost.get(r.postId).push(normalized);
          });
          onData(byPost);
        },
        function (err) {
          console.warn("Post reactions listener warning:", err);
        }
      );
  }

  function subscribeToUserLikes(uid, onData) {
    return subscribeToAllPostReactions(function (byPost) {
      onData(byPost);
    });
  }

  async function setPostReaction(post, currentUser, currentReactionType, nextReactionType) {
    var likeId = U.getLikeId(post.postId, currentUser.uid);
    var likeRef = HMM.db.collection("likes").doc(likeId);
    var postRef = HMM.db.collection("posts").doc(post.postId);

    if (currentReactionType && (!nextReactionType || currentReactionType === nextReactionType)) {
      var delBatch = HMM.db.batch();
      delBatch.delete(likeRef);
      delBatch.update(postRef, { likesCount: HMM.increment(-1) });
      await delBatch.commit();
      return null;
    }

    var type = U.REACTION_MAP[nextReactionType] ? nextReactionType : "like";
    var role = U.isOfficialAdminUser(currentUser) ? "admin" : "member";

    if (currentReactionType) {
      await likeRef.update({
        reactionType: type,
        userName: currentUser.name,
        userUsername: currentUser.username,
        userAvatarUrl: currentUser.avatarUrl || "",
        userAvatarColor: currentUser.avatarColor || "#006A4E",
        userRole: role,
        updatedAt: HMM.serverTimestamp(),
      });
      return type;
    }

    var addBatch = HMM.db.batch();
    addBatch.set(likeRef, {
      likeId: likeId,
      postId: post.postId,
      userId: currentUser.uid,
      reactionType: type,
      userName: currentUser.name,
      userUsername: currentUser.username,
      userAvatarUrl: currentUser.avatarUrl || "",
      userAvatarColor: currentUser.avatarColor || "#006A4E",
      userRole: role,
      createdAt: HMM.serverTimestamp(),
      updatedAt: HMM.serverTimestamp(),
    });
    addBatch.update(postRef, { likesCount: HMM.increment(1) });
    await addBatch.commit();

    if (post.authorId !== currentUser.uid) {
      var meta = U.getReactionMeta(type);
      await U.createNotificationRecord({
        recipientId: post.authorId,
        sender: currentUser,
        type: "like",
        referenceId: post.postId,
        message: currentUser.name + " reacted " + meta.emoji + " (" + meta.label + ") to your post.",
      });
    }
    return type;
  }

  function subscribeToPostComments(postId, onData) {
    return HMM.db
      .collection("comments")
      .where("postId", "==", postId)
      .where("visibility", "==", "public")
      .limit(100)
      .onSnapshot(
        function (snap) {
          var list = snap.docs
            .map(function (d) { return d.data(); })
            .sort(function (a, b) { return U.timestampToMs(a.createdAt) - U.timestampToMs(b.createdAt); });
          onData(list);
        },
        function () {}
      );
  }

  function subscribeToCommentReactionsForPost(postId, onData) {
    return HMM.db
      .collection("commentReactions")
      .where("postId", "==", postId)
      .limit(300)
      .onSnapshot(
        function (snap) {
          var byComment = new Map();
          snap.docs.forEach(function (d) {
            var r = d.data();
            if (!r || !r.commentId || !r.userId) return;
            var normalized = {
              reactionId: r.reactionId || d.id,
              commentId: r.commentId,
              postId: r.postId,
              userId: r.userId,
              reactionType: U.REACTION_MAP[r.reactionType] ? r.reactionType : "like",
              userName: r.userName || "KLORIX Member",
              userUsername: r.userUsername || "",
              userAvatarUrl: r.userAvatarUrl || "",
              userAvatarColor: r.userAvatarColor || "#006A4E",
              userRole: r.userRole || "member",
              createdAt: r.createdAt,
            };
            if (!byComment.has(r.commentId)) byComment.set(r.commentId, []);
            byComment.get(r.commentId).push(normalized);
          });
          onData(byComment);
        },
        function () {}
      );
  }

  async function setCommentReaction(comment, currentUser, currentType, nextType) {
    var reactionId = U.getCommentReactionId(comment.commentId, currentUser.uid);
    var ref = HMM.db.collection("commentReactions").doc(reactionId);

    if (currentType && (!nextType || currentType === nextType)) {
      await ref.delete();
      return null;
    }

    var type = U.REACTION_MAP[nextType] ? nextType : "like";
    var role = U.isOfficialAdminUser(currentUser) ? "admin" : "member";

    if (currentType) {
      await ref.update({
        reactionType: type,
        userName: currentUser.name,
        userUsername: currentUser.username,
        userAvatarUrl: currentUser.avatarUrl || "",
        userAvatarColor: currentUser.avatarColor || "#006A4E",
        userRole: role,
        updatedAt: HMM.serverTimestamp(),
      });
      return type;
    }

    await ref.set({
      reactionId: reactionId,
      commentId: comment.commentId,
      postId: comment.postId,
      userId: currentUser.uid,
      reactionType: type,
      userName: currentUser.name,
      userUsername: currentUser.username,
      userAvatarUrl: currentUser.avatarUrl || "",
      userAvatarColor: currentUser.avatarColor || "#006A4E",
      userRole: role,
      createdAt: HMM.serverTimestamp(),
      updatedAt: HMM.serverTimestamp(),
    });
    return type;
  }

  async function addComment(post, author, rawText, replyTarget) {
    var text = U.sanitizeText(rawText, U.LIMITS.COMMENT_TEXT_MAX);
    if (!text) throw new Error("Comment cannot be empty.");

    var mentions = U.extractMentions(text).slice(0, 10);
    var commentId = U.generateId("cmt");
    var commentDoc = {
      commentId: commentId,
      postId: post.postId,
      authorId: author.uid,
      authorName: author.name,
      authorUsername: author.username,
      authorAvatarUrl: author.avatarUrl || "",
      authorAvatarColor: author.avatarColor || "#006A4E",
      authorRole: U.isOfficialAdminUser(author) ? "admin" : "member",
      mentions: mentions,
      text: text,
      visibility: "public",
      createdAt: HMM.serverTimestamp(),
    };

    if (replyTarget && replyTarget.parentCommentId) {
      commentDoc.parentCommentId = String(replyTarget.parentCommentId).slice(0, 128);
      if (replyTarget.replyToAuthorId) {
        commentDoc.replyToAuthorId = String(replyTarget.replyToAuthorId).slice(0, 128);
      }
      if (replyTarget.replyToAuthorName) {
        commentDoc.replyToAuthorName = U.sanitizeText(replyTarget.replyToAuthorName, 80);
      }
      if (replyTarget.replyToAuthorUsername) {
        commentDoc.replyToAuthorUsername = U.normalizeUsername(replyTarget.replyToAuthorUsername).slice(0, 30);
      }
    }

    await HMM.db.collection("comments").doc(commentId).set(commentDoc);
    HMM.db
      .collection("posts")
      .doc(post.postId)
      .update({ commentsCount: HMM.increment(1) })
      .catch(function () {});

    var replyRecipientId =
      replyTarget && replyTarget.replyToAuthorId && replyTarget.replyToAuthorId !== author.uid
        ? replyTarget.replyToAuthorId
        : "";

    if (replyRecipientId) {
      await U.createNotificationRecord({
        recipientId: replyRecipientId,
        sender: author,
        type: "comment",
        referenceId: post.postId,
        message: author.name + " replied to your comment.",
      });
    }

    if (post.authorId !== author.uid && post.authorId !== replyRecipientId) {
      await U.createNotificationRecord({
        recipientId: post.authorId,
        sender: author,
        type: "comment",
        referenceId: post.postId,
        message: author.name + " commented on your post.",
      });
    }

    if (mentions.length > 0) {
      notifyMentionedAndTaggedUsers({
        sender: author,
        postId: post.postId,
        mentions: mentions,
        taggedUsers: [],
        contextKind: "comment",
        excludeUid: replyRecipientId || post.authorId,
      });
    }

    return commentId;
  }

  async function deleteComment(postId, commentId) {
    await HMM.db.collection("comments").doc(commentId).delete();
    HMM.db
      .collection("posts")
      .doc(postId)
      .update({ commentsCount: HMM.increment(-1) })
      .catch(function () {});
  }

  async function incrementShareCount(postId) {
    await HMM.db.collection("posts").doc(postId).update({
      sharesCount: HMM.increment(1),
    });
  }

  // ============================================================================
  // ANONYMOUS IN-FEED PROMO / VIDEO / AD CARD RENDERER (ZERO AUTHOR INFO)
  // ============================================================================
  function renderAnonymousPromoCard(promo) {
    if (!promo) return "";
    var labelText = promo.label || "Featured";
    var mediaHtml = "";

    if (promo.promoType === "embed" && promo.embedUrl) {
      mediaHtml = U.renderEmbedPlayerHtml({
        provider: promo.embedProvider,
        embedUrl: promo.embedUrl,
        aspect: promo.embedAspect || "16:9",
      });
    } else if (promo.imageUrl) {
      var safeImg = U.safeAvatarUrl(promo.imageUrl);
      if (safeImg) {
        mediaHtml =
          '<div class="feed-promo-image-wrap">' +
          (promo.ctaUrl
            ? '<a href="' + U.escapeHtml(promo.ctaUrl) + '" target="_blank" rel="noopener noreferrer">' +
              '<img src="' + U.escapeHtml(safeImg) + '" alt="' + U.escapeHtml(promo.title || labelText) + '" loading="lazy" /></a>'
            : '<button type="button" class="media-lightbox-trigger" data-lightbox-img="' + U.escapeHtml(safeImg) + '">' +
              '<img src="' + U.escapeHtml(safeImg) + '" alt="' + U.escapeHtml(promo.title || labelText) + '" loading="lazy" /></button>') +
          "</div>";
      }
    }

    if (!mediaHtml && !promo.title && !promo.caption) return "";

    return (
      '<aside class="card feed-promo-card" aria-label="' + U.escapeHtml(labelText) + '">' +
      '<div class="feed-promo-top">' +
      '<span class="feed-promo-badge">' + U.ICONS.sparkles + " " + U.escapeHtml(labelText) + "</span>" +
      (promo.ctaUrl
        ? '<a href="' + U.escapeHtml(promo.ctaUrl) + '" target="_blank" rel="noopener noreferrer" class="feed-promo-cta">' +
          U.escapeHtml(promo.ctaText || "Learn more") + " ↗</a>"
        : "") +
      "</div>" +
      (promo.title ? '<h3 class="feed-promo-title">' + U.escapeHtml(promo.title) + "</h3>" : "") +
      (promo.caption ? '<div class="feed-promo-caption">' + U.linkifyText(promo.caption) + "</div>" : "") +
      mediaHtml +
      "</aside>"
    );
  }

  // ============================================================================
  // REACTION UI HELPERS (Dock, Summary Bar & Who Reacted Modal)
  // ============================================================================
  function summarizeReactions(list) {
    var counts = {};
    (list || []).forEach(function (r) {
      var t = U.REACTION_MAP[r.reactionType] ? r.reactionType : "like";
      counts[t] = (counts[t] || 0) + 1;
    });
    var topTypes = Object.keys(counts)
      .sort(function (a, b) { return counts[b] - counts[a]; })
      .slice(0, 3);
    return { total: (list || []).length, counts: counts, topTypes: topTypes };
  }

  function renderReactionDockHtml(attrName, targetId, compact) {
    return (
      '<div class="reaction-dock ' + (compact ? "reaction-dock-sm" : "") + '" role="toolbar" aria-label="Choose a reaction">' +
      U.REACTIONS.map(function (r) {
        return (
          '<button type="button" class="reaction-dock-item" ' +
          attrName + '="' + U.escapeHtml(targetId) + '" data-reaction-type="' + r.type + '" title="' + r.label + '" aria-label="' + r.label + '">' +
          '<span class="reaction-emoji">' + r.emoji + "</span>" +
          '<span class="reaction-tooltip">' + r.label + "</span></button>"
        );
      }).join("") +
      "</div>"
    );
  }

  function buildReactorTooltip(list) {
    if (!list || list.length === 0) return "";
    var preview = list.slice(0, 6).map(function (r) {
      return U.getReactionMeta(r.reactionType).emoji + " " + r.userName;
    });
    if (list.length > 6) preview.push("+" + (list.length - 6) + " more");
    return preview.join("\n");
  }

  function openReactorsModal(title, reactionsList) {
    var list = reactionsList || [];
    var summary = summarizeReactions(list);
    var activeFilter = "all";

    var tabsHtml =
      '<button type="button" class="tab-btn active" data-rfilter="all">All <span class="tab-count">' + list.length + "</span></button>" +
      U.REACTIONS.filter(function (r) { return summary.counts[r.type] > 0; })
        .map(function (r) {
          return (
            '<button type="button" class="tab-btn" data-rfilter="' + r.type + '">' +
            r.emoji + ' <span class="tab-count">' + summary.counts[r.type] + "</span></button>"
          );
        })
        .join("");

    U.openModal(
      title || "Reactions",
      '<div class="tabs" id="reactors-modal-tabs" style="margin-bottom:12px;">' + tabsHtml + "</div>" +
        '<div id="reactors-modal-list" style="max-height:360px;overflow-y:auto;"></div>',
      function (body, close) {
        var listEl = body.querySelector("#reactors-modal-list");
        function renderList() {
          var filtered = activeFilter === "all"
            ? list
            : list.filter(function (r) { return r.reactionType === activeFilter; });
          if (filtered.length === 0) {
            listEl.innerHTML = '<p class="text-muted" style="font-size:13.5px;padding:16px 0;text-align:center;">No reactions yet.</p>';
            return;
          }
          listEl.innerHTML = filtered
            .map(function (r) {
              var meta = U.getReactionMeta(r.reactionType);
              var isAdm = U.isOfficialAdminUser(r);
              var isVer = isAdm || U.isVerifiedUser(r);
              return (
                '<div class="user-row"><a href="/profile?uid=' + encodeURIComponent(r.userId) + '" class="user-row-left" data-close-modal="1">' +
                U.renderAvatarHtml({ name: r.userName, avatarUrl: r.userAvatarUrl, avatarColor: r.userAvatarColor, size: "sm", isAdmin: isAdm, isVerified: isVer }) +
                '<div class="user-row-meta"><span class="user-row-name">' + U.escapeHtml(r.userName) +
                (isVer ? " " + U.renderVerifiedBadgeHtml(r, "compact") : "") + "</span>" +
                (r.userUsername ? '<span class="user-row-handle">@' + U.escapeHtml(r.userUsername) + "</span>" : "") +
                "</div></a>" +
                '<span class="reactor-emoji-badge" title="' + meta.label + '">' + meta.emoji + " <span>" + meta.label + "</span></span></div>"
              );
            })
            .join("");
          listEl.querySelectorAll("[data-close-modal]").forEach(function (a) {
            a.addEventListener("click", close);
          });
        }

        body.querySelector("#reactors-modal-tabs").addEventListener("click", function (e) {
          var btn = e.target.closest("[data-rfilter]");
          if (!btn) return;
          activeFilter = btn.dataset.rfilter;
          body.querySelectorAll("#reactors-modal-tabs .tab-btn").forEach(function (b) {
            b.classList.toggle("active", b === btn);
          });
          renderList();
        });
        renderList();
      }
    );
  }

  function openSharePostModal(post, onQuotePost) {
    var shareUrl = U.isFileProtocol()
      ? window.location.href.split("#")[0] + "#feed?post=" + encodeURIComponent(post.postId)
      : window.location.origin + "/?post=" + encodeURIComponent(post.postId);
    var rawText =
      post.text ||
      (post.postType === "embed"
        ? "Shared an embedded video on KLORIX"
        : post.postType === "image"
        ? "Shared a photo on KLORIX"
        : "");
    var previewText = String(rawText).slice(0, 140) + (String(rawText).length > 140 ? "…" : "");

    U.openModal(
      "Share Post",
      '<div class="share-preview-box">' +
        '<div style="font-weight:700;font-size:13.5px;margin-bottom:4px;">' + U.escapeHtml(post.authorName) +
        ' <span class="text-muted" style="font-weight:500;">@' + U.escapeHtml(post.authorUsername) + "</span></div>" +
        '<div class="text-muted" style="font-size:13px;">' + U.escapeHtml(previewText) + "</div></div>" +
        '<div class="form-group" style="margin-top:14px;"><label class="form-label" for="share-url-input">Direct Post Link</label>' +
        '<div style="display:flex;gap:8px;">' +
        '<input id="share-url-input" class="form-input" type="text" readonly value="' + U.escapeHtml(shareUrl) + '" />' +
        '<button type="button" id="btn-copy-post-link" class="btn btn-primary">' + U.ICONS.copy + " Copy</button></div></div>" +
        '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:16px;">' +
        (typeof navigator.share === "function"
          ? '<button type="button" id="btn-native-share" class="btn btn-secondary" style="flex:1;">' + U.ICONS.share + " Share via Device</button>"
          : "") +
        (typeof onQuotePost === "function"
          ? '<button type="button" id="btn-quote-share" class="btn btn-outline" style="flex:1;">Quote to Feed</button>'
          : "") +
        "</div>",
      function (body, close) {
        var copyBtn = body.querySelector("#btn-copy-post-link");
        copyBtn.addEventListener("click", async function () {
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              await navigator.clipboard.writeText(shareUrl);
            } else {
              var inp = body.querySelector("#share-url-input");
              inp.select();
              document.execCommand("copy");
            }
            await incrementShareCount(post.postId).catch(function () {});
            U.showToast("Post link copied to clipboard!", "success");
            close();
          } catch (err) {
            U.showToast("Could not copy link automatically.", "error");
          }
        });

        var nativeBtn = body.querySelector("#btn-native-share");
        if (nativeBtn) {
          nativeBtn.addEventListener("click", async function () {
            try {
              await navigator.share({
                title: post.authorName + " on " + HMM.siteConfig.get().siteName,
                text: previewText,
                url: shareUrl,
              });
              await incrementShareCount(post.postId).catch(function () {});
              close();
            } catch (e) {}
          });
        }

        var quoteBtn = body.querySelector("#btn-quote-share");
        if (quoteBtn && typeof onQuotePost === "function") {
          quoteBtn.addEventListener("click", async function () {
            await incrementShareCount(post.postId).catch(function () {});
            close();
            onQuotePost('Sharing @' + post.authorUsername + '\'s post:\n"' + previewText + '"\n' + shareUrl);
          });
        }
      }
    );
  }

  // ============================================================================
  // REUSABLE INTERACTIVE POST LIST MANAGER
  // ============================================================================
  function createPostListManager(opts) {
    var container = opts.container;
    var ctx = opts.ctx;
    var readOnly = Boolean(opts.readOnly);
    var skipBlockFilter = Boolean(opts.skipBlockFilter);
    var onPostMutated = opts.onPostMutated;
    var onQuotePost = opts.onQuotePost;
    var highlightPostId = opts.highlightPostId || "";
    var postsMap = new Map();
    var reactionsByPost = new Map();
    var commentsByPost = new Map();
    var commentReactionsByPost = new Map();
    var commentUnsubs = new Map();
    var commentReactUnsubs = new Map();
    var mentionCleanups = [];
    var openComments = new Set();
    var expandedPostTexts = new Set();
    var replyTargetsByPost = new Map();
    var activePromos = opts.promos || [];

    var POST_TRUNCATE_CHARS = 260;
    var POST_TRUNCATE_LINES = 5;

    function isLongPostText(text) {
      var str = String(text || "");
      if (str.length > POST_TRUNCATE_CHARS) return true;
      var lines = str.split("\n");
      return lines.length > POST_TRUNCATE_LINES;
    }

    function getTruncatedPostPreview(text) {
      var str = String(text || "");
      var lines = str.split("\n");
      var sliced = str;
      if (lines.length > POST_TRUNCATE_LINES) {
        sliced = lines.slice(0, POST_TRUNCATE_LINES - 1).join("\n");
      }
      if (sliced.length > POST_TRUNCATE_CHARS - 20) {
        var cut = sliced.slice(0, POST_TRUNCATE_CHARS - 20);
        var lastSpace = cut.lastIndexOf(" ");
        if (lastSpace > POST_TRUNCATE_CHARS - 90) {
          cut = cut.slice(0, lastSpace);
        }
        sliced = cut;
      }
      return sliced.replace(/\s+$/, "");
    }

    function renderPostBodyHtml(post) {
      var text = String((post && post.text) || "");
      if (!text) return "";
      if (!isLongPostText(text)) {
        return U.linkifyText(text);
      }
      var isExp = expandedPostTexts.has(post.postId);
      if (isExp) {
        return (
          U.linkifyText(text) +
          ' <button type="button" class="post-see-more-btn" data-toggle-expand-post="' +
          U.escapeHtml(post.postId) +
          '">See less</button>'
        );
      }
      return (
        U.linkifyText(getTruncatedPostPreview(text)) +
        '… <button type="button" class="post-see-more-btn" data-toggle-expand-post="' +
        U.escapeHtml(post.postId) +
        '">See more</button>'
      );
    }

    function updateReplyBanner(postId) {
      var bar = container.querySelector('[data-reply-bar="' + CSS.escape(postId) + '"]');
      var form = container.querySelector('[data-comment-form="' + CSS.escape(postId) + '"]');
      var input = form ? form.querySelector("input") : null;
      var target = replyTargetsByPost.get(postId);
      if (bar) {
        if (target) {
          bar.innerHTML =
            '<span>' + U.ICONS.reply + ' Replying to <strong>' + U.escapeHtml(target.replyToAuthorName || "Member") + "</strong></span>" +
            '<button type="button" class="comment-reply-cancel" data-cancel-reply="' + U.escapeHtml(postId) + '" aria-label="Cancel reply">' + U.ICONS.close + "</button>";
          bar.classList.remove("hidden");
        } else {
          bar.innerHTML = "";
          bar.classList.add("hidden");
        }
      }
      if (input) {
        input.placeholder = target
          ? "Write a reply to " + (target.replyToAuthorName || "Member") + "..."
          : "Write a comment... (type @ to mention)";
      }
    }

    function getMyPostReaction(postId) {
      var list = reactionsByPost.get(postId) || [];
      for (var i = 0; i < list.length; i++) {
        if (list[i].userId === ctx.user.uid) return list[i].reactionType;
      }
      return null;
    }

    function getCommentReactions(postId, commentId) {
      var map = commentReactionsByPost.get(postId);
      return (map && map.get(commentId)) || [];
    }

    function getMyCommentReaction(postId, commentId) {
      var list = getCommentReactions(postId, commentId);
      for (var i = 0; i < list.length; i++) {
        if (list[i].userId === ctx.user.uid) return list[i].reactionType;
      }
      return null;
    }

    function cleanupMentionBindings() {
      mentionCleanups.forEach(function (fn) {
        try { fn(); } catch (e) {}
      });
      mentionCleanups = [];
    }

    function renderSingleCommentItem(c, postId, isReply, rootParentId) {
      var canDelete = !readOnly && (c.authorId === ctx.user.uid || ctx.isAdmin);
      var isAdm = U.isOfficialAdminUser(c);
      var isVer = isAdm || U.isVerifiedUser(c);
      var cReacts = getCommentReactions(postId, c.commentId);
      var myCReact = getMyCommentReaction(postId, c.commentId);
      var myMeta = myCReact ? U.getReactionMeta(myCReact) : null;
      var summary = summarizeReactions(cReacts);
      var replyTagHtml =
        isReply && c.replyToAuthorName
          ? '<span class="comment-reply-to-tag">' +
            U.ICONS.reply +
            " " +
            U.escapeHtml(c.replyToAuthorName) +
            "</span> "
          : "";

      return (
        '<div class="comment-item' + (isReply ? " comment-item-reply" : "") + '">' +
        '<a href="/profile?uid=' + encodeURIComponent(c.authorId) + '">' +
        U.renderAvatarHtml({ name: c.authorName, avatarUrl: c.authorAvatarUrl, avatarColor: c.authorAvatarColor, size: "xs", isAdmin: isAdm, isVerified: isVer }) +
        "</a>" +
        '<div class="comment-bubble-wrap">' +
        '<div class="comment-bubble">' +
        '<div class="comment-bubble-top">' +
        '<a href="/profile?uid=' + encodeURIComponent(c.authorId) + '" class="comment-author">' + U.escapeHtml(c.authorName) +
        (isVer ? " " + U.renderVerifiedBadgeHtml(c, "compact") : "") + "</a>" +
        '<span class="comment-time">' + U.escapeHtml(U.formatRelativeTime(c.createdAt)) + "</span>" +
        "</div>" +
        '<div class="comment-text">' + replyTagHtml + U.linkifyText(c.text) + "</div>" +
        "</div>" +
        '<div class="comment-actions">' +
        (!readOnly
          ? '<div class="reaction-picker-wrap reaction-picker-inline">' +
            '<button type="button" class="comment-react-btn ' + (myCReact ? "reacted" : "") + '" ' +
            (myMeta ? 'style="color:' + myMeta.color + ';" ' : "") +
            'data-comment-quick-react="' + U.escapeHtml(c.commentId) + '" data-post-id="' + U.escapeHtml(postId) + '">' +
            (myMeta ? myMeta.emoji + " " + myMeta.label : "Like") + "</button>" +
            renderReactionDockHtml("data-comment-react", c.commentId + "|" + postId, true) +
            "</div>" +
            '<button type="button" class="comment-reply-btn" data-reply-comment="' + U.escapeHtml(c.commentId) +
            '" data-post-id="' + U.escapeHtml(postId) +
            '" data-root-id="' + U.escapeHtml(rootParentId || c.commentId) +
            '" data-author-id="' + U.escapeHtml(c.authorId) +
            '" data-author-name="' + U.escapeHtml(c.authorName) +
            '" data-author-username="' + U.escapeHtml(c.authorUsername || "") + '">Reply</button>'
          : "") +
        (summary.total > 0
          ? '<button type="button" class="comment-react-summary" data-view-comment-reactors="' + U.escapeHtml(c.commentId) +
            '" data-post-id="' + U.escapeHtml(postId) + '" title="' + U.escapeHtml(buildReactorTooltip(cReacts)) + '">' +
            summary.topTypes.map(function (t) { return U.getReactionMeta(t).emoji; }).join("") +
            ' <span class="tabular-nums">' + summary.total + "</span></button>"
          : "") +
        (canDelete ? '<button type="button" data-del-comment="' + U.escapeHtml(c.commentId) + '" data-post-id="' + U.escapeHtml(postId) + '">Delete</button>' : "") +
        (!readOnly && c.authorId !== ctx.user.uid ? '<button type="button" data-report-comment="' + U.escapeHtml(c.commentId) + '">Report</button>' : "") +
        "</div></div></div>"
      );
    }

    function renderCommentsList(postId) {
      var listEl = container.querySelector('[data-comments-list="' + CSS.escape(postId) + '"]');
      if (!listEl) return;
      var rawComments = commentsByPost.get(postId) || [];
      var comments = skipBlockFilter
        ? rawComments
        : rawComments.filter(function (c) {
            return !(HMM.blocks && HMM.blocks.isEitherBlocked(c.authorId));
          });

      if (comments.length === 0) {
        listEl.innerHTML = '<p class="text-muted" style="font-size:13px;padding:4px 0;">No comments yet. Start the conversation!</p>';
        return;
      }

      var topLevel = [];
      var repliesByParent = new Map();
      var byId = new Map();
      comments.forEach(function (c) {
        if (c && c.commentId) byId.set(c.commentId, c);
      });

      comments.forEach(function (c) {
        if (c.parentCommentId && byId.has(c.parentCommentId)) {
          if (!repliesByParent.has(c.parentCommentId)) {
            repliesByParent.set(c.parentCommentId, []);
          }
          repliesByParent.get(c.parentCommentId).push(c);
        } else {
          topLevel.push(c);
        }
      });

      listEl.innerHTML = topLevel
        .map(function (parent) {
          var replies = repliesByParent.get(parent.commentId) || [];
          var repliesHtml =
            replies.length > 0
              ? '<div class="comment-replies-list">' +
                replies
                  .map(function (rep) {
                    return renderSingleCommentItem(rep, postId, true, parent.commentId);
                  })
                  .join("") +
                "</div>"
              : "";
          return (
            '<div class="comment-thread">' +
            renderSingleCommentItem(parent, postId, false, parent.commentId) +
            repliesHtml +
            "</div>"
          );
        })
        .join("");
    }

    function openCommentsForPost(postId) {
      if (!commentUnsubs.has(postId)) {
        commentUnsubs.set(
          postId,
          subscribeToPostComments(postId, function (comments) {
            commentsByPost.set(postId, comments);
            renderCommentsList(postId);
          })
        );
      }
      if (!commentReactUnsubs.has(postId)) {
        commentReactUnsubs.set(
          postId,
          subscribeToCommentReactionsForPost(postId, function (byComment) {
            commentReactionsByPost.set(postId, byComment);
            renderCommentsList(postId);
          })
        );
      }
      // Bind @mention autocomplete on the comment input
      var cmtInput = container.querySelector('[data-comment-form="' + CSS.escape(postId) + '"] input');
      if (cmtInput && !readOnly) {
        mentionCleanups.push(U.attachMentionAutocomplete(cmtInput, ctx.user.uid));
      }
    }

    function renderTaggedLine(taggedUsers) {
      if (!Array.isArray(taggedUsers) || taggedUsers.length === 0) return "";
      var links = taggedUsers.map(function (tu) {
        return (
          '<a href="/profile?uid=' + encodeURIComponent(tu.uid) + '" class="tagged-user-link">' +
          U.escapeHtml(tu.name || ("@" + tu.username)) + "</a>"
        );
      });
      var formatted =
        links.length === 1
          ? links[0]
          : links.length === 2
          ? links[0] + " and " + links[1]
          : links.slice(0, -1).join(", ") + ", and " + links[links.length - 1];
      return '<span class="post-tagged-with"> is with ' + formatted + "</span>";
    }

    function render(rawPosts, emptyTitle, emptySubtitle) {
      cleanupMentionBindings();
      var posts = skipBlockFilter
        ? rawPosts
        : (rawPosts || []).filter(function (p) {
            return !(HMM.blocks && HMM.blocks.isEitherBlocked(p.authorId));
          });

      postsMap = new Map(posts.map(function (p) { return [p.postId, p]; }));

      if (posts.length === 0) {
        var promoFallback =
          activePromos.length > 0 ? renderAnonymousPromoCard(activePromos[0]) : "";
        container.innerHTML =
          '<div class="card empty-state"><div class="empty-state-icon">' +
          U.ICONS.comment +
          "</div><h3>" + U.escapeHtml(emptyTitle || "No posts yet") + "</h3><p>" +
          U.escapeHtml(emptySubtitle || "Share your first update with the community.") +
          "</p></div>" +
          promoFallback;
        return;
      }

      var promoCursor = 0;
      var htmlParts = [];

      posts.forEach(function (post, idx) {
        var isOwn = post.authorId === ctx.user.uid;
        var canDelete = !readOnly && (isOwn || ctx.isAdmin);
        var isAuthorAdmin = U.isOfficialAdminUser(post);
        var isAuthorVerified = isAuthorAdmin || U.isVerifiedUser(post);
        var postReacts = reactionsByPost.get(post.postId) || [];
        var summary = summarizeReactions(postReacts);
        var totalReacts = Math.max(summary.total, post.likesCount || 0);
        var myReaction = getMyPostReaction(post.postId);
        var myMeta = myReaction ? U.getReactionMeta(myReaction) : null;
        var wasEdited = U.timestampToMs(post.updatedAt) - U.timestampToMs(post.createdAt) > 2000;
        var commentsVisible = openComments.has(post.postId);
        var isEmbedPost = post.postType === "embed" && post.embedUrl;
        var isImagePost = post.postType === "image" && post.imageUrl;
        var parsedImgObj = isImagePost ? U.parseSafeImageUrl(post.imageUrl) : null;
        var safePostImageUrl = parsedImgObj ? parsedImgObj.url : (isImagePost ? U.safeAvatarUrl(post.imageUrl) : "");
        var embedHtml = isEmbedPost
          ? U.renderEmbedPlayerHtml({
              provider: post.embedProvider,
              embedUrl: post.embedUrl,
              aspect: post.embedAspect || "16:9",
            })
          : "";
        var imagePostHtml = safePostImageUrl
          ? '<div class="post-image-wrap">' +
            '<button type="button" class="media-lightbox-trigger" data-lightbox-img="' + U.escapeHtml(safePostImageUrl) + '" aria-label="View full image">' +
            '<img src="' + U.escapeHtml(safePostImageUrl) + '" alt="Shared photo" class="post-image-media" loading="lazy" referrerpolicy="no-referrer" onerror="this.closest(\'.post-image-wrap\').classList.add(\'post-image-broken\')" />' +
            "</button>" +
            '<div class="post-image-error">Image could not be loaded from this URL.</div>' +
            "</div>"
          : "";
        var smartPreview = !isEmbedPost && !isImagePost ? U.renderSmartPreviewHtml(post.text) : "";
        var isHighlighted = highlightPostId && highlightPostId === post.postId;
        var taggedLine = renderTaggedLine(post.taggedUsers);

        var reactionSummaryRow =
          totalReacts > 0 || (post.commentsCount || 0) > 0 || (post.sharesCount || 0) > 0
            ? '<div class="post-stats-bar">' +
              (totalReacts > 0
                ? '<button type="button" class="reaction-summary-btn" data-view-post-reactors="' + U.escapeHtml(post.postId) +
                  '" title="' + U.escapeHtml(buildReactorTooltip(postReacts)) + '">' +
                  '<span class="reaction-emoji-stack">' +
                  (summary.topTypes.length > 0
                    ? summary.topTypes.map(function (t) { return "<span>" + U.getReactionMeta(t).emoji + "</span>"; }).join("")
                    : "<span>👍</span>") +
                  '</span><span class="tabular-nums">' + totalReacts + "</span></button>"
                : "<span></span>") +
              '<div class="post-stats-right text-muted tabular-nums">' +
              ((post.commentsCount || 0) > 0
                ? '<button type="button" class="post-stat-link" data-toggle-comments="' + U.escapeHtml(post.postId) + '">' +
                  post.commentsCount + (post.commentsCount === 1 ? " comment" : " comments") + "</button>"
                : "") +
              ((post.sharesCount || 0) > 0
                ? "<span>" + post.sharesCount + (post.sharesCount === 1 ? " share" : " shares") + "</span>"
                : "") +
              "</div></div>"
            : "";

        htmlParts.push(
          '<article class="card post-card ' + (isHighlighted ? "post-card-highlight" : "") + '" data-post-card="' + U.escapeHtml(post.postId) + '">' +
          '<div class="post-header"><div class="post-author">' +
          '<a href="/profile?uid=' + encodeURIComponent(post.authorId) + '">' +
          U.renderAvatarHtml({ name: post.authorName, avatarUrl: post.authorAvatarUrl, avatarColor: post.authorAvatarColor, size: "md", isAdmin: isAuthorAdmin, isVerified: isAuthorVerified }) +
          "</a>" +
          '<div class="post-author-meta">' +
          '<div class="post-author-line">' +
          '<a href="/profile?uid=' + encodeURIComponent(post.authorId) + '" class="post-author-name">' +
          U.escapeHtml(post.authorName) + (isAuthorVerified ? U.renderVerifiedBadgeHtml(post, "compact") : "") + "</a>" +
          taggedLine +
          "</div>" +
          '<div class="post-meta-sub"><span>@' + U.escapeHtml(post.authorUsername) + "</span><span>·</span><span>" +
          U.escapeHtml(U.formatRelativeTime(post.createdAt)) + "</span>" +
          (isEmbedPost
            ? '<span>·</span><span class="post-embed-pill">' +
              (String(post.embedUrl || "").indexOf("/plugins/post.php") !== -1
                ? U.ICONS.globe + " Facebook Post"
                : U.ICONS.video + " Video") +
              "</span>"
            : isImagePost
            ? '<span>·</span><span class="post-embed-pill">' + U.ICONS.image + " Photo</span>"
            : "") +
          (wasEdited ? "<span>· Edited</span>" : "") + "</div>" +
          "</div></div>" +
          (!readOnly
            ? '<div class="post-menu-wrap">' +
              '<button type="button" class="icon-btn" data-toggle-menu="' + U.escapeHtml(post.postId) + '" aria-label="Post options">' + U.ICONS.more + "</button>" +
              '<div class="post-dropdown hidden" data-post-menu="' + U.escapeHtml(post.postId) + '">' +
              (isOwn ? '<button type="button" data-edit-post="' + U.escapeHtml(post.postId) + '">' + U.ICONS.edit + " Edit post</button>" : "") +
              (canDelete ? '<button type="button" class="danger" data-delete-post="' + U.escapeHtml(post.postId) + '">' + U.ICONS.trash + " Delete post</button>" : "") +
              (!isOwn ? '<button type="button" class="danger" data-report-post="' + U.escapeHtml(post.postId) + '">' + U.ICONS.flag + " Report post</button>" : "") +
              "</div></div>"
            : "") +
          "</div>" +
          (post.text
            ? '<div class="post-body" data-post-body="' + U.escapeHtml(post.postId) + '">' + renderPostBodyHtml(post) + "</div>"
            : '<div class="post-body hidden" data-post-body="' + U.escapeHtml(post.postId) + '"></div>') +
          imagePostHtml +
          embedHtml +
          smartPreview +
          (!readOnly
            ? '<div class="post-edit-box hidden" data-edit-box="' + U.escapeHtml(post.postId) + '">' +
              '<textarea class="form-textarea" maxlength="' + U.LIMITS.POST_TEXT_MAX + '" data-edit-textarea="' + U.escapeHtml(post.postId) + '">' + U.escapeHtml(post.text || "") + "</textarea>" +
              '<div style="display:flex;justify-content:flex-end;gap:8px;">' +
              '<button type="button" class="btn btn-secondary btn-sm" data-cancel-edit="' + U.escapeHtml(post.postId) + '">Cancel</button>' +
              '<button type="button" class="btn btn-primary btn-sm" data-save-edit="' + U.escapeHtml(post.postId) + '">Save</button>' +
              "</div></div>"
            : "") +
          reactionSummaryRow +
          (!readOnly
            ? '<div class="post-actions">' +
              '<div class="reaction-picker-wrap">' +
              '<button type="button" class="post-action-btn ' + (myReaction ? "reacted" : "") + '" ' +
              (myMeta ? 'style="color:' + myMeta.color + ';" ' : "") +
              'data-quick-react="' + U.escapeHtml(post.postId) + '">' +
              (myMeta ? '<span class="react-btn-emoji">' + myMeta.emoji + "</span><span>" + myMeta.label + "</span>" : U.ICONS.thumbUp + "<span>Like</span>") +
              "</button>" +
              renderReactionDockHtml("data-post-react", post.postId, false) +
              "</div>" +
              '<button type="button" class="post-action-btn" data-toggle-comments="' + U.escapeHtml(post.postId) + '">' +
              U.ICONS.comment + "<span>Comment</span></button>" +
              '<button type="button" class="post-action-btn" data-share-post="' + U.escapeHtml(post.postId) + '">' +
              U.ICONS.share + "<span>Share</span></button>" +
              "</div>"
            : "") +
          '<div class="comments-section ' + (commentsVisible ? "" : "hidden") + '" data-comments-box="' + U.escapeHtml(post.postId) + '">' +
          (!readOnly
            ? '<div class="comment-replying-bar hidden" data-reply-bar="' + U.escapeHtml(post.postId) + '"></div>' +
              '<form class="comment-form" data-comment-form="' + U.escapeHtml(post.postId) + '">' +
              '<input type="text" maxlength="' + U.LIMITS.COMMENT_TEXT_MAX + '" placeholder="Write a comment... (type @ to mention)" required />' +
              '<button type="submit" class="btn btn-primary btn-sm">Send</button></form>'
            : "") +
          '<div class="comment-list" data-comments-list="' + U.escapeHtml(post.postId) + '"><p class="text-muted" style="font-size:13px;">Loading comments...</p></div>' +
          "</div></article>"
        );

        // Interleave anonymous Admin In-Feed Promos / Videos / Ads every N posts
        if (activePromos.length > 0) {
          var postNumber = idx + 1;
          var primaryInterval = Math.max(1, parseInt(activePromos[0].intervalPosts, 10) || 4);
          if (postNumber % primaryInterval === 0) {
            var promoItem = activePromos[promoCursor % activePromos.length];
            promoCursor++;
            htmlParts.push(renderAnonymousPromoCard(promoItem));
          }
        }
      });

      container.innerHTML = htmlParts.join("");
      U.hydrateLinkPreviews(container);
      if (U.fitFacebookPostEmbeds) U.fitFacebookPostEmbeds(container);

      openComments.forEach(function (postId) {
        if (postsMap.has(postId)) {
          openCommentsForPost(postId);
          renderCommentsList(postId);
          updateReplyBanner(postId);
        }
      });

      if (highlightPostId) {
        var targetCard = container.querySelector('[data-post-card="' + CSS.escape(highlightPostId) + '"]');
        if (targetCard) {
          targetCard.scrollIntoView({ behavior: "smooth", block: "center" });
          highlightPostId = "";
        }
      }
    }

    function isTouchLikeDevice() {
      try {
        return window.matchMedia("(hover: none)").matches || window.innerWidth <= 820;
      } catch (e) {
        return window.innerWidth <= 820;
      }
    }

    function closeAllReactionDocks(exceptWrap) {
      container.querySelectorAll(".reaction-picker-wrap.dock-open, .reaction-picker-wrap.open").forEach(function (w) {
        if (w !== exceptWrap) {
          w.classList.remove("dock-open");
          w.classList.remove("open");
        }
      });
    }

    function onDocClick(e) {
      if (!e.target.closest(".post-menu-wrap")) {
        container.querySelectorAll(".post-dropdown").forEach(function (d) { d.classList.add("hidden"); });
      }
      if (!e.target.closest(".reaction-picker-wrap")) {
        closeAllReactionDocks(null);
      }
    }
    document.addEventListener("click", onDocClick);

    var touchTimer = null;
    var longPressTriggered = false;
    container.addEventListener("touchstart", function (e) {
      if (readOnly) return;
      var trigger = e.target.closest("[data-quick-react], [data-comment-quick-react]");
      if (!trigger) return;
      var wrap = trigger.closest(".reaction-picker-wrap");
      if (!wrap) return;
      longPressTriggered = false;
      touchTimer = setTimeout(function () {
        longPressTriggered = true;
        closeAllReactionDocks(wrap);
        wrap.classList.add("dock-open");
      }, 280);
    }, { passive: true });
    container.addEventListener("touchend", function () { clearTimeout(touchTimer); }, { passive: true });
    container.addEventListener("touchmove", function () { clearTimeout(touchTimer); }, { passive: true });

    container.addEventListener("click", async function (e) {
      var ytWrap = e.target.closest("[data-yt-play]");
      if (ytWrap) {
        var vid = ytWrap.dataset.ytPlay;
        if (U.mediaController) U.mediaController.stopAll();
        var ratioEl = document.createElement("div");
        ratioEl.className = "video-embed-ratio";
        var ytIframe = document.createElement("iframe");
        ytIframe.src =
          "https://www.youtube-nocookie.com/embed/" +
          encodeURIComponent(vid) +
          "?autoplay=1&enablejsapi=1&rel=0";
        ytIframe.title = "YouTube video player";
        ytIframe.frameBorder = "0";
        ytIframe.allow =
          "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture";
        ytIframe.allowFullscreen = true;
        ytIframe.setAttribute("data-playable-embed", "1");
        ytIframe.setAttribute("data-embed-provider", "youtube");
        ytIframe.setAttribute(
          "data-clean-src",
          "https://www.youtube-nocookie.com/embed/" + encodeURIComponent(vid) + "?enablejsapi=1&rel=0"
        );
        ratioEl.appendChild(ytIframe);
        ytWrap.replaceWith(ratioEl);
        if (U.mediaController) U.mediaController.activate(ytIframe);
        return;
      }

      var fbExpandBtn = e.target.closest("[data-fb-expand]");
      if (fbExpandBtn) {
        var card = fbExpandBtn.closest(".native-embed-fb-post");
        var vp = card ? card.querySelector(".fb-post-embed-viewport") : null;
        if (vp) {
          var isExpanded = vp.getAttribute("data-fb-expanded") === "1";
          var baseH = parseInt(vp.getAttribute("data-fb-base-h") || vp.getAttribute("data-fb-h"), 10) || 680;
          if (isExpanded) {
            vp.setAttribute("data-fb-h", String(baseH));
            vp.setAttribute("data-fb-expanded", "0");
            fbExpandBtn.textContent = "Full size";
          } else {
            var expandedH = Math.min(1320, Math.max(baseH + 280, 920));
            vp.setAttribute("data-fb-h", String(expandedH));
            vp.setAttribute("data-fb-expanded", "1");
            fbExpandBtn.textContent = "Compact";
          }
          if (U.fitFacebookPostEmbeds) U.fitFacebookPostEmbeds(card);
        }
        return;
      }

      var lightboxBtn = e.target.closest("[data-lightbox-img]");
      if (lightboxBtn) {
        U.openImageLightbox(lightboxBtn.dataset.lightboxImg);
        return;
      }

      var expandPostBtn = e.target.closest("[data-toggle-expand-post]");
      if (expandPostBtn) {
        var expPid = expandPostBtn.dataset.toggleExpandPost;
        var expPost = postsMap.get(expPid);
        if (!expPost) return;
        if (expandedPostTexts.has(expPid)) expandedPostTexts.delete(expPid);
        else expandedPostTexts.add(expPid);
        var bodyEl = container.querySelector('[data-post-body="' + CSS.escape(expPid) + '"]');
        if (bodyEl) bodyEl.innerHTML = renderPostBodyHtml(expPost);
        return;
      }

      var viewPostReactsBtn = e.target.closest("[data-view-post-reactors]");
      if (viewPostReactsBtn) {
        var vPid = viewPostReactsBtn.dataset.viewPostReactors;
        openReactorsModal("Post Reactions", reactionsByPost.get(vPid) || []);
        return;
      }

      var viewCmtReactsBtn = e.target.closest("[data-view-comment-reactors]");
      if (viewCmtReactsBtn) {
        var vcCid = viewCmtReactsBtn.dataset.viewCommentReactors;
        var vcPid = viewCmtReactsBtn.dataset.postId;
        openReactorsModal("Comment Reactions", getCommentReactions(vcPid, vcCid));
        return;
      }

      var commentsBtn = e.target.closest("[data-toggle-comments]");
      if (commentsBtn) {
        var cpid = commentsBtn.dataset.toggleComments;
        var box = container.querySelector('[data-comments-box="' + CSS.escape(cpid) + '"]');
        if (!box) return;
        if (openComments.has(cpid)) {
          openComments.delete(cpid);
          box.classList.add("hidden");
          var u1 = commentUnsubs.get(cpid);
          if (u1) { u1(); commentUnsubs.delete(cpid); }
          var u2 = commentReactUnsubs.get(cpid);
          if (u2) { u2(); commentReactUnsubs.delete(cpid); }
        } else {
          openComments.add(cpid);
          box.classList.remove("hidden");
          openCommentsForPost(cpid);
        }
        return;
      }

      if (readOnly) return;

      var toggleMenuBtn = e.target.closest("[data-toggle-menu]");
      if (toggleMenuBtn) {
        var pid = toggleMenuBtn.dataset.toggleMenu;
        container.querySelectorAll(".post-dropdown").forEach(function (d) {
          if (d.dataset.postMenu === pid) d.classList.toggle("hidden");
          else d.classList.add("hidden");
        });
        return;
      }

      var postReactBtn = e.target.closest("[data-post-react]");
      if (postReactBtn) {
        var rPid = postReactBtn.dataset.postReact;
        var rType = postReactBtn.dataset.reactionType;
        var postObj = postsMap.get(rPid);
        var wrapEl = postReactBtn.closest(".reaction-picker-wrap");
        if (wrapEl) {
          wrapEl.classList.remove("dock-open");
          wrapEl.classList.remove("open");
        }
        if (!postObj) return;
        try {
          await setPostReaction(postObj, ctx.profile, getMyPostReaction(rPid), rType);
        } catch (err) {
          U.showToast(U.getFriendlyErrorMessage(err), "error");
        }
        return;
      }

      var quickReactBtn = e.target.closest("[data-quick-react]");
      if (quickReactBtn) {
        if (longPressTriggered) {
          longPressTriggered = false;
          return;
        }
        var qWrap = quickReactBtn.closest(".reaction-picker-wrap");
        // On mobile/touch screens: first tap opens the 7-reaction dock so users can pick any reaction easily
        if (isTouchLikeDevice() && qWrap && !qWrap.classList.contains("dock-open")) {
          closeAllReactionDocks(qWrap);
          qWrap.classList.add("dock-open");
          return;
        }
        if (qWrap) {
          qWrap.classList.remove("dock-open");
          qWrap.classList.remove("open");
        }
        var qPid = quickReactBtn.dataset.quickReact;
        var qPost = postsMap.get(qPid);
        if (!qPost) return;
        var existingType = getMyPostReaction(qPid);
        quickReactBtn.disabled = true;
        try {
          await setPostReaction(qPost, ctx.profile, existingType, existingType ? null : "like");
        } catch (err) {
          U.showToast(U.getFriendlyErrorMessage(err), "error");
        } finally {
          quickReactBtn.disabled = false;
        }
        return;
      }

      var cmtReactBtn = e.target.closest("[data-comment-react]");
      if (cmtReactBtn) {
        var parts = String(cmtReactBtn.dataset.commentReact || "").split("|");
        var cid = parts[0];
        var cPostId = parts[1];
        var cType = cmtReactBtn.dataset.reactionType;
        var cWrap = cmtReactBtn.closest(".reaction-picker-wrap");
        if (cWrap) {
          cWrap.classList.remove("dock-open");
          cWrap.classList.remove("open");
        }
        var cmts = commentsByPost.get(cPostId) || [];
        var targetCmt = cmts.find(function (x) { return x.commentId === cid; });
        if (!targetCmt) return;
        try {
          await setCommentReaction(targetCmt, ctx.profile, getMyCommentReaction(cPostId, cid), cType);
        } catch (err) {
          U.showToast(U.getFriendlyErrorMessage(err), "error");
        }
        return;
      }

      var cmtQuickBtn = e.target.closest("[data-comment-quick-react]");
      if (cmtQuickBtn) {
        if (longPressTriggered) {
          longPressTriggered = false;
          return;
        }
        var cqWrap = cmtQuickBtn.closest(".reaction-picker-wrap");
        if (isTouchLikeDevice() && cqWrap && !cqWrap.classList.contains("dock-open")) {
          closeAllReactionDocks(cqWrap);
          cqWrap.classList.add("dock-open");
          return;
        }
        if (cqWrap) {
          cqWrap.classList.remove("dock-open");
          cqWrap.classList.remove("open");
        }
        var qCid = cmtQuickBtn.dataset.commentQuickReact;
        var qCPid = cmtQuickBtn.dataset.postId;
        var qCmts = commentsByPost.get(qCPid) || [];
        var qTarget = qCmts.find(function (x) { return x.commentId === qCid; });
        if (!qTarget) return;
        var curC = getMyCommentReaction(qCPid, qCid);
        try {
          await setCommentReaction(qTarget, ctx.profile, curC, curC ? null : "like");
        } catch (err) {
          U.showToast(U.getFriendlyErrorMessage(err), "error");
        }
        return;
      }

      var shareBtn = e.target.closest("[data-share-post]");
      if (shareBtn) {
        var sp = postsMap.get(shareBtn.dataset.sharePost);
        if (!sp) return;
        openSharePostModal(sp, onQuotePost);
        return;
      }

      var editBtn = e.target.closest("[data-edit-post]");
      if (editBtn) {
        var epid = editBtn.dataset.editPost;
        var m = container.querySelector('[data-post-menu="' + CSS.escape(epid) + '"]');
        var b = container.querySelector('[data-post-body="' + CSS.escape(epid) + '"]');
        var eb = container.querySelector('[data-edit-box="' + CSS.escape(epid) + '"]');
        if (m) m.classList.add("hidden");
        if (b) b.classList.add("hidden");
        if (eb) eb.classList.remove("hidden");
        return;
      }

      var cancelEditBtn = e.target.closest("[data-cancel-edit]");
      if (cancelEditBtn) {
        var cepid = cancelEditBtn.dataset.cancelEdit;
        var cb = container.querySelector('[data-post-body="' + CSS.escape(cepid) + '"]');
        var ceb = container.querySelector('[data-edit-box="' + CSS.escape(cepid) + '"]');
        var pObj = postsMap.get(cepid);
        if (cb && pObj && pObj.text) cb.classList.remove("hidden");
        if (ceb) ceb.classList.add("hidden");
        return;
      }

      var saveEditBtn = e.target.closest("[data-save-edit]");
      if (saveEditBtn) {
        var sepid = saveEditBtn.dataset.saveEdit;
        var textarea = container.querySelector('[data-edit-textarea="' + CSS.escape(sepid) + '"]');
        if (!textarea) return;
        saveEditBtn.disabled = true;
        try {
          await updatePostText(sepid, textarea.value, postsMap.get(sepid));
          U.showToast("Post updated.", "success");
          var sb = container.querySelector('[data-post-body="' + CSS.escape(sepid) + '"]');
          var seb = container.querySelector('[data-edit-box="' + CSS.escape(sepid) + '"]');
          if (sb) sb.classList.remove("hidden");
          if (seb) seb.classList.add("hidden");
          if (onPostMutated) onPostMutated();
        } catch (err) {
          U.showToast(U.getFriendlyErrorMessage(err), "error");
        } finally {
          saveEditBtn.disabled = false;
        }
        return;
      }

      var delBtn = e.target.closest("[data-delete-post]");
      if (delBtn) {
        var dp = postsMap.get(delBtn.dataset.deletePost);
        if (!dp) return;
        delBtn.disabled = true;
        try {
          await deletePost(dp, dp.authorId === ctx.user.uid);
          U.showToast("Post deleted.", "success");
          if (onPostMutated) onPostMutated();
        } catch (err) {
          U.showToast(U.getFriendlyErrorMessage(err), "error");
          delBtn.disabled = false;
        }
        return;
      }

      var reportBtn = e.target.closest("[data-report-post]");
      if (reportBtn) {
        var rp = postsMap.get(reportBtn.dataset.reportPost);
        if (!rp) return;
        var rm = container.querySelector('[data-post-menu="' + CSS.escape(rp.postId) + '"]');
        if (rm) rm.classList.add("hidden");
        ctx.openReport({
          targetType: "post",
          targetId: rp.postId,
          label: "post by @" + rp.authorUsername,
        });
        return;
      }

      var replyCmtBtn = e.target.closest("[data-reply-comment]");
      if (replyCmtBtn) {
        var repPostId = replyCmtBtn.dataset.postId;
        var repRootId = replyCmtBtn.dataset.rootId || replyCmtBtn.dataset.replyComment;
        replyTargetsByPost.set(repPostId, {
          parentCommentId: repRootId,
          replyToAuthorId: replyCmtBtn.dataset.authorId || "",
          replyToAuthorName: replyCmtBtn.dataset.authorName || "Member",
          replyToAuthorUsername: replyCmtBtn.dataset.authorUsername || "",
        });
        updateReplyBanner(repPostId);
        var repInput = container.querySelector('[data-comment-form="' + CSS.escape(repPostId) + '"] input');
        if (repInput) {
          repInput.focus();
          repInput.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
        return;
      }

      var cancelReplyBtn = e.target.closest("[data-cancel-reply]");
      if (cancelReplyBtn) {
        var crPostId = cancelReplyBtn.dataset.cancelReply;
        replyTargetsByPost.delete(crPostId);
        updateReplyBanner(crPostId);
        return;
      }

      var delCmtBtn = e.target.closest("[data-del-comment]");
      if (delCmtBtn) {
        delCmtBtn.disabled = true;
        try {
          await deleteComment(delCmtBtn.dataset.postId, delCmtBtn.dataset.delComment);
          U.showToast("Comment removed.");
        } catch (err) {
          U.showToast(U.getFriendlyErrorMessage(err), "error");
          delCmtBtn.disabled = false;
        }
        return;
      }

      var reportCmtBtn = e.target.closest("[data-report-comment]");
      if (reportCmtBtn) {
        ctx.openReport({
          targetType: "comment",
          targetId: reportCmtBtn.dataset.reportComment,
          label: "this comment",
        });
      }
    });

    container.addEventListener("submit", async function (e) {
      if (readOnly) return;
      var form = e.target.closest("[data-comment-form]");
      if (!form) return;
      e.preventDefault();
      var pid = form.dataset.commentForm;
      var post = postsMap.get(pid);
      var input = form.querySelector("input");
      var submitBtn = form.querySelector('button[type="submit"]');
      if (!post || !input || !input.value.trim()) return;
      var activeReply = replyTargetsByPost.get(pid) || null;
      submitBtn.disabled = true;
      try {
        await addComment(post, ctx.profile, input.value, activeReply);
        input.value = "";
        if (activeReply) {
          replyTargetsByPost.delete(pid);
          updateReplyBanner(pid);
        }
      } catch (err) {
        U.showToast(U.getFriendlyErrorMessage(err), "error");
      } finally {
        submitBtn.disabled = false;
      }
    });

    return {
      setReactionsMap: function (nextMap) { reactionsByPost = nextMap || new Map(); },
      setLikedSet: function (nextMap) { reactionsByPost = nextMap || new Map(); },
      setPromos: function (nextPromos) { activePromos = Array.isArray(nextPromos) ? nextPromos : []; },
      render: render,
      cleanup: function () {
        document.removeEventListener("click", onDocClick);
        cleanupMentionBindings();
        commentUnsubs.forEach(function (u) { u(); });
        commentUnsubs.clear();
        commentReactUnsubs.forEach(function (u) { u(); });
        commentReactUnsubs.clear();
      },
    };
  }

  // ============================================================================
  // VISITED PROFILES AFFINITY & SMART FEED ORDERING
  // ============================================================================
  var VISITED_PROFILES_KEY = "klorix_visited_profiles";

  function getVisitedProfilesMap() {
    try {
      var raw = localStorage.getItem(VISITED_PROFILES_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function recordProfileVisit(uid) {
    if (!uid) return;
    try {
      var map = getVisitedProfilesMap();
      var prev = map[uid] || { count: 0, lastAt: 0 };
      map[uid] = { count: Math.min((prev.count || 0) + 1, 50), lastAt: Date.now() };
      var keys = Object.keys(map);
      if (keys.length > 60) {
        keys.sort(function (a, b) { return (map[b].lastAt || 0) - (map[a].lastAt || 0); });
        var trimmed = {};
        keys.slice(0, 60).forEach(function (k) { trimmed[k] = map[k]; });
        map = trimmed;
      }
      localStorage.setItem(VISITED_PROFILES_KEY, JSON.stringify(map));
    } catch (e) {}
  }

  function rankSmartFeedPosts(posts) {
    if (!Array.isArray(posts) || posts.length <= 1) return posts || [];
    // Always keep the newest / most recent posts at the very top (including new users)
    return posts.slice().sort(function (a, b) {
      return U.timestampToMs(b.createdAt) - U.timestampToMs(a.createdAt);
    });
  }

  // ============================================================================
  // REUSABLE COMPACT CLICK-TO-EXPAND POST COMPOSER (TEXT / IMAGE URL / EMBED)
  // ============================================================================
  function mountCompactComposer(containerEl, ctx, options) {
    if (!containerEl) return { cleanup: function () {}, expandWithText: function () {} };
    var opts = options || {};
    var composerMode = "text"; // 'text' | 'image' | 'embed'
    var selectedEmbedAspect = "auto";
    var isExpanded = false;
    var isMeAdmin = U.isOfficialAdminUser(ctx.profile) || ctx.isAdmin;
    var isMeVerified = isMeAdmin || U.isVerifiedUser(ctx.profile);
    var firstName = (ctx.profile.name || "Friend").split(" ")[0];
    var uidPrefix = "cmp_" + Math.random().toString(36).slice(2, 7);

    containerEl.innerHTML =
      '<section class="card composer-card fb-composer-card" id="' + uidPrefix + '_card">' +
      // Default collapsed single-row Facebook-style bar (Prompt box left + clickable Profile Avatar right)
      '<div class="fb-composer-bar" id="' + uidPrefix + '_collapsed">' +
      '<button type="button" class="fb-composer-trigger" id="' + uidPrefix + '_trigger">' +
      "What's on your mind, " + U.escapeHtml(firstName) + "?</button>" +
      '<a href="/profile" class="fb-composer-avatar-link" title="My Profile" aria-label="My Profile">' +
      U.renderAvatarHtml({
        name: ctx.profile.name,
        avatarUrl: ctx.profile.avatarUrl,
        avatarColor: ctx.profile.avatarColor,
        size: "md",
        isAdmin: isMeAdmin,
        isVerified: isMeVerified,
      }) +
      "</a>" +
      "</div>" +

      // Compact expanded inline composer (hidden until user clicks/taps the prompt box)
      '<div class="fb-composer-expanded hidden" id="' + uidPrefix + '_expanded">' +
      '<div class="fb-composer-exp-head">' +
      '<div class="fb-composer-exp-author">' +
      U.renderAvatarHtml({
        name: ctx.profile.name,
        avatarUrl: ctx.profile.avatarUrl,
        avatarColor: ctx.profile.avatarColor,
        size: "xs",
        isAdmin: isMeAdmin,
        isVerified: isMeVerified,
      }) +
      '<div class="fb-composer-exp-meta"><strong class="name-with-badge">' + U.escapeHtml(ctx.profile.name) +
      (isMeVerified ? " " + U.renderVerifiedBadgeHtml(ctx.profile, "compact") : "") + "</strong>" +
      '<span>@' + U.escapeHtml(ctx.profile.username) + "</span></div></div>" +
      '<button type="button" class="icon-btn icon-btn-sm" id="' + uidPrefix + '_collapse" aria-label="Close composer">' + U.ICONS.close + "</button>" +
      "</div>" +
      '<div class="composer-mode-tabs composer-mode-tabs-compact" id="' + uidPrefix + '_tabs" role="tablist">' +
      '<button type="button" class="composer-mode-tab active" data-cmode="text" role="tab">' + U.ICONS.edit + "<span>Text</span></button>" +
      '<button type="button" class="composer-mode-tab" data-cmode="image" role="tab">' + U.ICONS.image + "<span>Image URL</span></button>" +
      '<button type="button" class="composer-mode-tab" data-cmode="embed" role="tab">' + U.ICONS.video + "<span>Embed</span></button>" +
      "</div>" +
      '<textarea id="' + uidPrefix + '_input" class="composer-textarea composer-textarea-compact" rows="2" maxlength="' + U.LIMITS.POST_TEXT_MAX + '" placeholder="What\'s on your mind, ' + U.escapeHtml(firstName) + '? (@mention, #hashtag)"></textarea>' +

      // Direct Image URL Panel
      '<div id="' + uidPrefix + '_image_box" class="composer-embed-box composer-image-box hidden">' +
      '<label class="form-label" for="' + uidPrefix + '_image_input" style="font-size:12px;margin-bottom:2px;">Direct Image URL (.png, .jpg, .gif, .webp)</label>' +
      '<input id="' + uidPrefix + '_image_input" class="form-input composer-url-input" type="url" maxlength="2000" placeholder="https://example.com/photo.jpg" />' +
      '<div id="' + uidPrefix + '_image_status" class="composer-embed-status text-muted">Paste a direct image link ending in .png, .jpg, .jpeg, .gif, or .webp.</div>' +
      '<div id="' + uidPrefix + '_image_preview" class="composer-image-preview hidden"></div>' +
      "</div>" +

      // Embed Video / Facebook Post Panel
      '<div id="' + uidPrefix + '_embed_box" class="composer-embed-box hidden">' +
      '<label class="form-label" for="' + uidPrefix + '_embed_input" style="font-size:12px;margin-bottom:2px;">Paste Facebook Post/Video or YouTube embed &lt;iframe&gt; or link</label>' +
      '<textarea id="' + uidPrefix + '_embed_input" class="form-textarea font-mono" rows="2" placeholder=\'<iframe src="https://www.facebook.com/plugins/video.php?..."></iframe> or link\'></textarea>' +
      '<div id="' + uidPrefix + '_embed_status" class="composer-embed-status text-muted">Supports Facebook Posts, Videos &amp; Reels, YouTube &amp; Vimeo.</div>' +
      '<div id="' + uidPrefix + '_aspect_bar" class="embed-aspect-bar hidden">' +
      '<span class="embed-aspect-label">Size:</span>' +
      '<button type="button" class="embed-aspect-btn active" data-aspect-pick="auto">Auto</button>' +
      '<button type="button" class="embed-aspect-btn" data-aspect-pick="16:9">16:9</button>' +
      '<button type="button" class="embed-aspect-btn" data-aspect-pick="1:1">1:1</button>' +
      '<button type="button" class="embed-aspect-btn" data-aspect-pick="9:16">9:16</button>' +
      "</div>" +
      '<div id="' + uidPrefix + '_fb_height_bar" class="embed-aspect-bar hidden">' +
      '<span class="embed-aspect-label">Post Height:</span>' +
      '<button type="button" class="embed-aspect-btn active" data-fbh-pick="0">Auto</button>' +
      '<button type="button" class="embed-aspect-btn" data-fbh-pick="620">Medium</button>' +
      '<button type="button" class="embed-aspect-btn" data-fbh-pick="820">Tall</button>' +
      '<button type="button" class="embed-aspect-btn" data-fbh-pick="1040">Full</button>' +
      "</div>" +
      '<div id="' + uidPrefix + '_embed_preview"></div>' +
      "</div>" +
      '<div id="' + uidPrefix + '_live_preview"></div>' +
      '<div class="composer-footer fb-composer-footer">' +
      '<span class="composer-counter" id="' + uidPrefix + '_counter">0 / ' + U.LIMITS.POST_TEXT_MAX + "</span>" +
      '<div class="fb-composer-submit-group">' +
      '<button type="button" id="' + uidPrefix + '_cancel" class="btn btn-secondary btn-sm">Cancel</button>' +
      '<button type="button" id="' + uidPrefix + '_submit" class="btn btn-primary btn-sm" disabled>' + U.ICONS.send + "<span>Post</span></button>" +
      "</div></div></div></section>";

    var collapsedBar = document.getElementById(uidPrefix + "_collapsed");
    var triggerBtn = document.getElementById(uidPrefix + "_trigger");
    var expandedBox = document.getElementById(uidPrefix + "_expanded");
    var collapseBtn = document.getElementById(uidPrefix + "_collapse");
    var cancelBtn = document.getElementById(uidPrefix + "_cancel");
    var tabsEl = document.getElementById(uidPrefix + "_tabs");
    var inputEl = document.getElementById(uidPrefix + "_input");
    var imageBox = document.getElementById(uidPrefix + "_image_box");
    var imageInput = document.getElementById(uidPrefix + "_image_input");
    var imageStatus = document.getElementById(uidPrefix + "_image_status");
    var imagePreviewEl = document.getElementById(uidPrefix + "_image_preview");
    var embedBox = document.getElementById(uidPrefix + "_embed_box");
    var embedInput = document.getElementById(uidPrefix + "_embed_input");
    var embedStatus = document.getElementById(uidPrefix + "_embed_status");
    var embedAspectBar = document.getElementById(uidPrefix + "_aspect_bar");
    var fbHeightBar = document.getElementById(uidPrefix + "_fb_height_bar");
    var selectedFbPostHeight = 0;
    var embedPreviewEl = document.getElementById(uidPrefix + "_embed_preview");
    var livePreviewEl = document.getElementById(uidPrefix + "_live_preview");
    var counterEl = document.getElementById(uidPrefix + "_counter");
    var submitBtn = document.getElementById(uidPrefix + "_submit");

    var cleanupMention = U.attachMentionAutocomplete(inputEl, ctx.user.uid);
    var lastPreviewUrl = "";
    var previewTimer = null;

    function expandComposer(mode) {
      isExpanded = true;
      collapsedBar.classList.add("hidden");
      expandedBox.classList.remove("hidden");
      if (mode === "embed" || mode === "image") {
        setComposerMode(mode);
      } else {
        inputEl.focus();
      }
    }

    function collapseComposer() {
      isExpanded = false;
      expandedBox.classList.add("hidden");
      collapsedBar.classList.remove("hidden");
    }

    function updateSubmitState() {
      var hasText = inputEl.value.trim().length > 0;
      if (composerMode === "embed") {
        submitBtn.disabled = !Boolean(U.parseSafeEmbedInput(embedInput.value));
      } else if (composerMode === "image") {
        submitBtn.disabled = !Boolean(U.parseSafeImageUrl(imageInput.value));
      } else {
        submitBtn.disabled = !hasText;
      }
    }

    function updateComposerPreview() {
      if (composerMode !== "text") {
        livePreviewEl.innerHTML = "";
        return;
      }
      var urls = U.extractUrls(inputEl.value);
      var firstUrl = urls[0] || "";
      if (firstUrl === lastPreviewUrl) return;
      lastPreviewUrl = firstUrl;
      if (!firstUrl) {
        livePreviewEl.innerHTML = "";
        return;
      }
      livePreviewEl.innerHTML = U.renderSmartPreviewHtml(firstUrl);
      U.hydrateLinkPreviews(livePreviewEl);
    }

    function updateImagePreview() {
      var raw = imageInput.value.trim();
      if (!raw) {
        imageStatus.textContent = "Paste a direct image link ending in .png, .jpg, .jpeg, .gif, or .webp.";
        imageStatus.className = "composer-embed-status text-muted";
        imagePreviewEl.innerHTML = "";
        imagePreviewEl.classList.add("hidden");
        updateSubmitState();
        return;
      }
      var parsed = U.parseSafeImageUrl(raw);
      if (!parsed) {
        imageStatus.textContent = "Please paste a valid direct image URL (e.g. https://site.com/photo.png or .jpg / .gif).";
        imageStatus.className = "composer-embed-status err";
        imagePreviewEl.innerHTML = "";
        imagePreviewEl.classList.add("hidden");
        updateSubmitState();
        return;
      }
      imageStatus.textContent = "Loading image preview (" + parsed.ext.toUpperCase() + ")...";
      imageStatus.className = "composer-embed-status text-muted";
      imagePreviewEl.classList.remove("hidden");
      imagePreviewEl.innerHTML =
        '<img src="' + U.escapeHtml(parsed.url) + '" alt="Image preview" referrerpolicy="no-referrer" />';
      var imgNode = imagePreviewEl.querySelector("img");
      if (imgNode) {
        imgNode.onload = function () {
          imageStatus.textContent = "Valid image ready to post!";
          imageStatus.className = "composer-embed-status ok";
        };
        imgNode.onerror = function () {
          imageStatus.textContent = "Could not load this image URL. Check that it is a public direct image link.";
          imageStatus.className = "composer-embed-status err";
          imagePreviewEl.innerHTML = "";
          imagePreviewEl.classList.add("hidden");
        };
      }
      updateSubmitState();
    }

    function setComposerMode(mode) {
      composerMode = mode === "embed" ? "embed" : mode === "image" ? "image" : "text";
      tabsEl.querySelectorAll(".composer-mode-tab").forEach(function (t) {
        t.classList.toggle("active", t.dataset.cmode === composerMode);
      });
      embedBox.classList.toggle("hidden", composerMode !== "embed");
      imageBox.classList.toggle("hidden", composerMode !== "image");
      inputEl.placeholder =
        composerMode === "embed" || composerMode === "image"
          ? "Add an optional caption, @mentions, or #hashtags..."
          : "What's on your mind, " + firstName + "? (@mention, #hashtag)";
      if (composerMode === "embed") {
        livePreviewEl.innerHTML = "";
        embedInput.focus();
      } else if (composerMode === "image") {
        livePreviewEl.innerHTML = "";
        imageInput.focus();
      } else {
        updateComposerPreview();
      }
      updateSubmitState();
    }

    function updateEmbedPreview() {
      var raw = embedInput.value.trim();
      if (!raw) {
        embedStatus.textContent = "Supports Facebook Posts, Videos & Reels, YouTube & Vimeo.";
        embedStatus.className = "composer-embed-status text-muted";
        if (embedAspectBar) embedAspectBar.classList.add("hidden");
        if (fbHeightBar) fbHeightBar.classList.add("hidden");
        embedPreviewEl.innerHTML = "";
        updateSubmitState();
        return;
      }
      var parsed = U.parseSafeEmbedInput(raw);
      if (parsed) {
        var effectiveAspect =
          parsed.kind !== "post" && selectedEmbedAspect !== "auto"
            ? selectedEmbedAspect
            : parsed.aspect;
        var previewPayload = Object.assign({}, parsed, {
          aspect: effectiveAspect,
          customHeight: parsed.kind === "post" && selectedFbPostHeight ? selectedFbPostHeight : 0,
        });
        var detectedName =
          parsed.provider === "facebook" && parsed.kind !== "post"
            ? effectiveAspect === "9:16"
              ? "Facebook Reel (Vertical)"
              : "Facebook Video (" + (parsed.width && parsed.height && selectedEmbedAspect === "auto" ? parsed.width + "×" + parsed.height : effectiveAspect) + ")"
            : parsed.label;
        embedStatus.textContent = "Valid " + detectedName + " detected — ready to embed natively!";
        embedStatus.className = "composer-embed-status ok";
        if (embedAspectBar) {
          embedAspectBar.classList.toggle("hidden", parsed.kind === "post");
        }
        if (fbHeightBar) {
          fbHeightBar.classList.toggle("hidden", parsed.kind !== "post");
        }
        embedPreviewEl.innerHTML = U.renderEmbedPlayerHtml(previewPayload);
        if (U.fitFacebookPostEmbeds) U.fitFacebookPostEmbeds(embedPreviewEl);
      } else {
        embedStatus.textContent = "Unrecognized embed. Paste a Facebook Post/Video or YouTube/Vimeo <iframe> code or link.";
        embedStatus.className = "composer-embed-status err";
        if (embedAspectBar) embedAspectBar.classList.add("hidden");
        if (fbHeightBar) fbHeightBar.classList.add("hidden");
        embedPreviewEl.innerHTML = "";
      }
      updateSubmitState();
    }

    triggerBtn.addEventListener("click", function () {
      expandComposer("text");
    });
    collapseBtn.addEventListener("click", collapseComposer);
    cancelBtn.addEventListener("click", collapseComposer);

    tabsEl.addEventListener("click", function (e) {
      var btn = e.target.closest("[data-cmode]");
      if (!btn) return;
      setComposerMode(btn.dataset.cmode);
    });

    if (embedAspectBar) {
      embedAspectBar.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-aspect-pick]");
        if (!btn) return;
        selectedEmbedAspect = btn.dataset.aspectPick || "auto";
        embedAspectBar.querySelectorAll("[data-aspect-pick]").forEach(function (b) {
          b.classList.toggle("active", b === btn);
        });
        updateEmbedPreview();
      });
    }

    if (fbHeightBar) {
      fbHeightBar.addEventListener("click", function (e) {
        var btn = e.target.closest("[data-fbh-pick]");
        if (!btn) return;
        selectedFbPostHeight = parseInt(btn.dataset.fbhPick || "0", 10) || 0;
        fbHeightBar.querySelectorAll("[data-fbh-pick]").forEach(function (b) {
          b.classList.toggle("active", b === btn);
        });
        updateEmbedPreview();
      });
    }

    imageInput.addEventListener("input", updateImagePreview);

    embedInput.addEventListener("input", function () {
      selectedEmbedAspect = "auto";
      selectedFbPostHeight = 0;
      if (embedAspectBar) {
        embedAspectBar.querySelectorAll("[data-aspect-pick]").forEach(function (b) {
          b.classList.toggle("active", b.dataset.aspectPick === "auto");
        });
      }
      if (fbHeightBar) {
        fbHeightBar.querySelectorAll("[data-fbh-pick]").forEach(function (b) {
          b.classList.toggle("active", b.dataset.fbhPick === "0");
        });
      }
      updateEmbedPreview();
    });

    inputEl.addEventListener("input", function () {
      var len = inputEl.value.length;
      counterEl.textContent = len + " / " + U.LIMITS.POST_TEXT_MAX;
      counterEl.classList.toggle("near-limit", len > U.LIMITS.POST_TEXT_MAX - 120);
      updateSubmitState();
      clearTimeout(previewTimer);
      previewTimer = setTimeout(updateComposerPreview, 350);
    });

    submitBtn.addEventListener("click", async function () {
      submitBtn.disabled = true;
      try {
        await createPost(ctx.profile, inputEl.value, {
          postType: composerMode,
          imageUrl: composerMode === "image" ? imageInput.value : "",
          embedRaw: composerMode === "embed" ? embedInput.value : "",
          embedAspectOverride: composerMode === "embed" && selectedEmbedAspect !== "auto" ? selectedEmbedAspect : "",
          fbPostHeightOverride: composerMode === "embed" && selectedFbPostHeight ? selectedFbPostHeight : 0,
        });
        inputEl.value = "";
        imageInput.value = "";
        imagePreviewEl.innerHTML = "";
        imagePreviewEl.classList.add("hidden");
        imageStatus.textContent = "Paste a direct image link ending in .png, .jpg, .jpeg, .gif, or .webp.";
        imageStatus.className = "composer-embed-status text-muted";
        embedInput.value = "";
        selectedEmbedAspect = "auto";
        selectedFbPostHeight = 0;
        if (embedAspectBar) {
          embedAspectBar.classList.add("hidden");
          embedAspectBar.querySelectorAll("[data-aspect-pick]").forEach(function (b) {
            b.classList.toggle("active", b.dataset.aspectPick === "auto");
          });
        }
        if (fbHeightBar) {
          fbHeightBar.classList.add("hidden");
          fbHeightBar.querySelectorAll("[data-fbh-pick]").forEach(function (b) {
            b.classList.toggle("active", b.dataset.fbhPick === "0");
          });
        }
        embedPreviewEl.innerHTML = "";
        embedStatus.textContent = "Supports Facebook Posts, Videos & Reels, YouTube & Vimeo.";
        embedStatus.className = "composer-embed-status text-muted";
        lastPreviewUrl = "";
        livePreviewEl.innerHTML = "";
        counterEl.textContent = "0 / " + U.LIMITS.POST_TEXT_MAX;
        setComposerMode("text");
        collapseComposer();
        U.showToast("Post published!", "success");
        if (typeof opts.onPublished === "function") opts.onPublished();
      } catch (err) {
        U.showToast(U.getFriendlyErrorMessage(err), "error");
        updateSubmitState();
      }
    });

    return {
      expandWithText: function (text) {
        expandComposer("text");
        setComposerMode("text");
        inputEl.value = text || "";
        inputEl.dispatchEvent(new Event("input"));
        inputEl.focus();
      },
      isExpanded: function () { return isExpanded; },
      cleanup: function () {
        clearTimeout(previewTimer);
        cleanupMention();
      },
    };
  }

  // ============================================================================
  // HOME FEED VIEW CONTROLLER (#feed)
  // ============================================================================
  function mountFeedView(ctx, params) {
    var pageLimit = 30;
    var feedFilter = "for_you";
    var allPosts = [];
    var activeAnnouncements = [];
    var socialState = {
      friendUids: new Set(),
      followingUids: new Set(),
      incomingBySender: new Map(),
      outgoingByReceiver: new Map(),
    };
    var unsubFeed = null;
    var highlightPostId = params ? params.get("post") || "" : "";

    ctx.mainEl.innerHTML =
      '<div id="feed-composer-slot"></div>' +
      '<div id="feed-announcements-slot" class="feed-announcements-slot"></div>' +
      '<div class="feed-filter-bar">' +
      '<div class="filter-group" id="feed-filter-group">' +
      '<button type="button" class="filter-btn active" data-filter="for_you">Latest</button>' +
      '<button type="button" class="filter-btn" data-filter="network">Friends &amp; Following</button>' +
      "</div></div>" +
      '<div id="feed-posts-container" class="feed-posts-stack">' +
      '<div class="card empty-state"><div class="spinner"></div><p>Loading community feed...</p></div></div>' +
      '<div id="feed-load-more-wrap" class="hidden" style="text-align:center;margin-top:14px;">' +
      '<button type="button" id="feed-load-more-btn" class="btn btn-secondary">Load more posts</button></div>';

    var composerSlot = document.getElementById("feed-composer-slot");
    var announcementsSlot = document.getElementById("feed-announcements-slot");
    var postsContainer = document.getElementById("feed-posts-container");

    var composerController = mountCompactComposer(composerSlot, ctx);

    var postManager = createPostListManager({
      container: postsContainer,
      ctx: ctx,
      highlightPostId: highlightPostId,
      onQuotePost: function (quoteText) {
        composerController.expandWithText(quoteText);
        window.scrollTo({ top: 0, behavior: "smooth" });
      },
    });

    // ---- Official Global Announcements Strip ----
    function renderAnnouncements() {
      if (!announcementsSlot) return;
      if (!activeAnnouncements || activeAnnouncements.length === 0) {
        announcementsSlot.innerHTML = "";
        return;
      }
      announcementsSlot.innerHTML = activeAnnouncements
        .map(function (a) {
          var safeImg = U.safeAvatarUrl(a.imageUrl || "");
          return (
            '<section class="card announcement-card" data-ann-id="' + U.escapeHtml(a.announcementId) + '">' +
            '<div class="announcement-header">' +
            '<div class="announcement-badge-row">' +
            '<span class="announcement-pill">' + U.ICONS.megaphone + " Official Announcement</span>" +
            '<span class="announcement-time text-muted">' + U.escapeHtml(U.formatRelativeTime(a.createdAt)) + "</span>" +
            "</div>" +
            (ctx.isAdmin
              ? '<div class="announcement-admin-btns">' +
                '<button type="button" class="btn btn-ghost btn-sm" data-edit-ann="' + U.escapeHtml(a.announcementId) + '">' + U.ICONS.edit + " Edit</button>" +
                '<button type="button" class="btn btn-ghost btn-sm text-danger" data-del-ann="' + U.escapeHtml(a.announcementId) + '" aria-label="Delete announcement">' + U.ICONS.trash + "</button>" +
                "</div>"
              : "") +
            "</div>" +
            '<div class="announcement-author-row">' +
            '<a href="/profile?uid=' + encodeURIComponent(a.authorId) + '" class="announcement-author-link">' +
            U.renderAvatarHtml({
              name: a.authorName,
              avatarUrl: a.authorAvatarUrl,
              avatarColor: a.authorAvatarColor,
              size: "sm",
              isAdmin: true,
            }) +
            '<div class="announcement-author-meta">' +
            '<span class="announcement-author-name">' +
            "<strong>" + U.escapeHtml(a.authorName) + "</strong>" +
            U.renderAdminBadgeHtml("compact") +
            "</span>" +
            '<span class="announcement-author-handle">@' + U.escapeHtml(a.authorUsername || "admin") + " · Official Admin</span>" +
            "</div></a></div>" +
            '<h3 class="announcement-title">' + U.escapeHtml(a.title) + "</h3>" +
            '<div class="announcement-body">' + U.linkifyText(a.message) + "</div>" +
            (safeImg
              ? '<button type="button" class="announcement-img-btn" data-ann-lightbox="' + U.escapeHtml(safeImg) + '" aria-label="View announcement image">' +
                '<img src="' + U.escapeHtml(safeImg) + '" alt="' + U.escapeHtml(a.title) + '" loading="lazy" /></button>'
              : "") +
            "</section>"
          );
        })
        .join("");
    }

    announcementsSlot.addEventListener("click", async function (e) {
      var imgBtn = e.target.closest("[data-ann-lightbox]");
      if (imgBtn) {
        U.openImageLightbox(imgBtn.dataset.annLightbox);
        return;
      }
      var editBtn = e.target.closest("[data-edit-ann]");
      if (editBtn && ctx.isAdmin) {
        var found = activeAnnouncements.find(function (a) { return a.announcementId === editBtn.dataset.editAnn; });
        if (found) HMM.announcements.openCreateEditModal(ctx.profile, found);
        return;
      }
      var delBtn = e.target.closest("[data-del-ann]");
      if (delBtn && ctx.isAdmin) {
        delBtn.disabled = true;
        try {
          await HMM.announcements.remove(delBtn.dataset.delAnn);
          U.showToast("Announcement removed.", "success");
        } catch (err) {
          U.showToast(U.getFriendlyErrorMessage(err), "error");
          delBtn.disabled = false;
        }
      }
    });

    function renderFiltered() {
      var list =
        feedFilter === "network"
          ? allPosts.filter(function (p) {
              return (
                p.authorId === ctx.user.uid ||
                socialState.friendUids.has(p.authorId) ||
                socialState.followingUids.has(p.authorId)
              );
            })
          : rankSmartFeedPosts(allPosts, ctx.user.uid, socialState);

      postManager.render(
        list,
        feedFilter === "network" ? "Your network feed is quiet" : "No posts yet",
        feedFilter === "network"
          ? "Add friends or follow people on Explore to see their posts here."
          : "Be the first to share something on " + HMM.siteConfig.get().siteName + "!"
      );

      var loadMoreWrap = document.getElementById("feed-load-more-wrap");
      if (loadMoreWrap) {
        loadMoreWrap.classList.toggle("hidden", allPosts.length < pageLimit || pageLimit >= 100);
      }
    }

    document.getElementById("feed-filter-group").addEventListener("click", function (e) {
      var btn = e.target.closest(".filter-btn");
      if (!btn) return;
      feedFilter = btn.dataset.filter;
      document.querySelectorAll("#feed-filter-group .filter-btn").forEach(function (b) {
        b.classList.toggle("active", b === btn);
      });
      renderFiltered();
    });

    function attachFeedSubscription() {
      if (unsubFeed) unsubFeed();
      unsubFeed = subscribeToFeedPosts(
        pageLimit,
        function (posts) { allPosts = posts; renderFiltered(); },
        function (err) { U.showToast(U.getFriendlyErrorMessage(err), "error"); }
      );
    }

    document.getElementById("feed-load-more-btn").addEventListener("click", function () {
      pageLimit = Math.min(pageLimit + 30, 100);
      attachFeedSubscription();
    });

    var unsubReacts = subscribeToAllPostReactions(function (byPost) {
      postManager.setReactionsMap(byPost);
      renderFiltered();
    });

    var unsubSocial = HMM.friends.subscribeToSocialState(ctx.user.uid, function (next) {
      socialState = next;
      renderFiltered();
    });

    var unsubAnnouncements = HMM.announcements.subscribeActive(function (list) {
      activeAnnouncements = list;
      renderAnnouncements();
    });

    var unsubPromos = HMM.promos.subscribeActive(function (promos) {
      postManager.setPromos(promos);
      renderFiltered();
    });

    var unsubBlocks = HMM.blocks.subscribe(function () {
      renderFiltered();
    });

    attachFeedSubscription();

    ctx.onCleanup(function () {
      composerController.cleanup();
      if (unsubFeed) unsubFeed();
      if (unsubReacts) unsubReacts();
      if (unsubSocial) unsubSocial();
      if (unsubAnnouncements) unsubAnnouncements();
      if (unsubPromos) unsubPromos();
      if (unsubBlocks) unsubBlocks();
      postManager.cleanup();
    });
  }

  HMM.feed = {
    createPost: createPost,
    updatePostText: updatePostText,
    deletePost: deletePost,
    subscribeToFeedPosts: subscribeToFeedPosts,
    getUserPosts: getUserPosts,
    subscribeToAllPostReactions: subscribeToAllPostReactions,
    subscribeToUserLikes: subscribeToUserLikes,
    setPostReaction: setPostReaction,
    createPostListManager: createPostListManager,
    renderAnonymousPromoCard: renderAnonymousPromoCard,
    mountCompactComposer: mountCompactComposer,
    recordProfileVisit: recordProfileVisit,
    mountView: mountFeedView,
  };
})(window.HMM = window.HMM || {});
