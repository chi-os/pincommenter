import express from 'express';
import { randomUUID } from 'node:crypto';
import { getRequestListener } from '@hono/node-server';
import {
  createServer,
  getServerPort,
  context,
  reddit,
  redis,
  scheduler,
  settings,
} from '@devvit/web/server';
import type { TaskRequest, TaskResponse } from '@devvit/web/server';
import type {
  OnPostSubmitRequest,
  OnPostFlairUpdateRequest,
  TriggerResponse,
} from '@devvit/web/shared';
import { forms } from '../routes/forms';
import { menu } from '../routes/menu';
import { formatCommentText, isFlairExcluded, parseRule } from '../core/rules';

type T1 = `t1_${string}`;
type T3 = `t3_${string}`;

type CommentModel = Awaited<ReturnType<typeof reddit.submitComment>>;

type CommentState =
  | { status: 'scheduling'; token: string }
  | { status: 'waiting'; jobId: string }
  | { status: 'posted' | 'partial'; commentIds: T1[] }
  | { status: 'failed'; commentIds: T1[]; errorCount: number };

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const isUserModerator = async (
  subredditName: string,
  username: string
): Promise<boolean> => {
  const moderators = await reddit.getModerators({ subredditName }).all();
  return moderators.some(
    (moderator) => moderator.username.toLowerCase() === username.toLowerCase()
  );
};

const isUserApproved = async (
  subredditName: string,
  username: string
): Promise<boolean> => {
  const approvedUsers = await reddit.getApprovedUsers({ subredditName }).all();
  return approvedUsers.some(
    (user) => user.username.toLowerCase() === username.toLowerCase()
  );
};

const app = express();
const menuHandler = getRequestListener(menu.fetch);
const formsHandler = getRequestListener(forms.fetch);
app.use('/internal/menu', (req, res, next) => {
  void menuHandler(req, res).catch(next);
});
app.use('/internal/form', (req, res, next) => {
  void formsHandler(req, res).catch(next);
});
app.use(express.json());
const router = express.Router();

// ---------------------------------------------------------
// 1. TRIGGER: onPostSubmit
// ---------------------------------------------------------
router.post<string, never, TriggerResponse, OnPostSubmitRequest>(
  '/internal/triggers/on-post-submit',
  async (req, res) => {
    const post = req.body.post;

    if (!post || !context.subredditName) {
      console.log('🛑 [onPostSubmit] Kontext oder Post ist undefined.');
      res.json({ status: 'ignored' });
      return;
    }

    const postId = post.id as T3;
    const subredditName = context.subredditName;

    try {
      const fullPost = await reddit.getPostById(postId);
      if (!fullPost) {
        console.log(`🛑 [onPostSubmit] Post ${postId} nicht gefunden.`);
        res.json({ status: 'ignored' });
        return;
      }

      const authorName = fullPost.authorName ?? '';

      // Moderatoren-Check
      const ignoreModerators =
        ((await settings.get('ignoreModerators')) as boolean) ?? true;
      if (ignoreModerators && authorName) {
        const isMod = await isUserModerator(subredditName, authorName);
        if (isMod) {
          console.log(
            `⏭️ [onPostSubmit] Post ${postId} stammt von Moderator u/${authorName}. Überspringe.`
          );
          res.json({ status: 'ok' });
          return;
        }
      }

      // Approved Members Check
      const ignoreApprovedUsers =
        ((await settings.get('ignoreApprovedUsers')) as boolean) ?? false;
      if (ignoreApprovedUsers && authorName) {
        const isApproved = await isUserApproved(subredditName, authorName);
        if (isApproved) {
          console.log(
            `⏭️ [onPostSubmit] Post ${postId} stammt von Approved Member u/${authorName}. Überspringe.`
          );
          res.json({ status: 'ok' });
          return;
        }
      }

      // Flair Blacklist Check (Case-Insensitive)
      const currentFlair = fullPost.flair?.text;
      const excludedFlairsConfig =
        ((await settings.get('excludedFlairs')) as string) ?? '';

      if (isFlairExcluded(currentFlair, excludedFlairsConfig)) {
        console.log(
          `⏭️ [onPostSubmit] Post ${postId} ignoriert (Flair-Ausschluss: "${currentFlair ?? ''}").`
        );
        res.json({ status: 'ok' });
        return;
      }

      // 1. Keyword-Auswertung
      const enableKeyword =
        ((await settings.get('enableKeyword')) as boolean) ?? false;
      const matchBehavior =
        ((await settings.get('matchBehavior')) as string) ?? 'keyword_only';
      const keywordRulesRaw =
        ((await settings.get('keywordRules')) as string) ?? '';

      const searchTarget = `${fullPost.title ?? ''} \n ${fullPost.body ?? ''}`;
      let matchedKeywordComment: string | null = null;

      if (enableKeyword && keywordRulesRaw) {
        const normalizedRules = keywordRulesRaw.includes(';;')
          ? keywordRulesRaw.split(';;')
          : keywordRulesRaw.split('\n');

        for (const rawRule of normalizedRules) {
          const parsed = parseRule(rawRule.trim());
          if (!parsed) continue;

          const { condition, commentText } = parsed;

          if (condition.startsWith('regex:')) {
            const pattern = condition.substring(6).trim();
            try {
              const regex = new RegExp(pattern, 'i');
              if (regex.test(searchTarget)) {
                matchedKeywordComment = commentText;
                break;
              }
            } catch (error) {
              console.log(
                `🛑 [onPostSubmit] Ungültiges Regex-Muster "${pattern}": ${String(error)}`
              );
            }
          } else {
            const keyword = condition.toLowerCase();
            if (searchTarget.toLowerCase().includes(keyword)) {
              matchedKeywordComment = commentText;
              break;
            }
          }
        }
      }

      // 2. Standard-Kommentar
      const enableStandard =
        ((await settings.get('enableStandard')) as boolean) ?? true;
      let standardCommentText: string | null = null;

      if (enableStandard) {
        const rawStandard =
          ((await settings.get('standardComment')) as string) ?? '';
        standardCommentText =
          rawStandard.trim().length > 0 ? rawStandard.trim() : null;
      }

      // 3. Finale Kommentar-Liste bestimmen
      const commentsToPost: string[] = [];

      if (matchedKeywordComment) {
        console.log(
          `💬 [onPostSubmit] Keyword-Treffer für Post ${postId} gefunden.`
        );
        if (matchBehavior === 'both' && standardCommentText) {
          commentsToPost.push(standardCommentText);
        }
        commentsToPost.push(matchedKeywordComment);
      } else if (standardCommentText) {
        commentsToPost.push(standardCommentText);
      }

      if (commentsToPost.length === 0) {
        console.log(
          `⏭️ [onPostSubmit] Keine Kommentare für ${postId} geplant.`
        );
        res.json({ status: 'ok' });
        return;
      }

      const displayAuthor = authorName || 'Redditor';
      const preparedTexts = commentsToPost.map((text) =>
        formatCommentText(text, displayAuthor)
      );

      const redisKey = `state_${postId}`;
      const parsedWaitTime = Number(await settings.get('waitTimeSeconds'));
      const waitTimeSeconds =
        Number.isFinite(parsedWaitTime) && parsedWaitTime >= 1
          ? parsedWaitTime
          : 60;
      const reservation = JSON.stringify({
        status: 'scheduling',
        token: randomUUID(),
      } satisfies CommentState);
      const stateExpiration = new Date(
        Date.now() + (waitTimeSeconds + 24 * 60 * 60) * 1000
      );
      const reservationResult = await redis.set(redisKey, reservation, {
        nx: true,
        expiration: stateExpiration,
      });

      if (reservationResult !== 'OK') {
        console.log(
          `⏭️ [onPostSubmit] Post ${postId} wird bereits bearbeitet.`
        );
        res.json({ status: 'ok' });
        return;
      }

      let jobId: string;
      try {
        jobId = await scheduler.runJob({
          name: 'postCommentJob',
          data: { postId: postId, texts: preparedTexts },
          runAt: new Date(Date.now() + waitTimeSeconds * 1000),
        });

        if ((await redis.get(redisKey)) !== reservation) {
          await scheduler.cancelJob(jobId);
          res.json({ status: 'ok' });
          return;
        }

        const state: CommentState = { status: 'waiting', jobId };
        const stateResult = await redis.set(redisKey, JSON.stringify(state), {
          xx: true,
          expiration: stateExpiration,
        });
        if (stateResult !== 'OK') {
          await scheduler.cancelJob(jobId);
          res.json({ status: 'ok' });
          return;
        }
      } catch (error) {
        if ((await redis.get(redisKey)) === reservation) {
          await redis.del(redisKey);
        }
        throw error;
      }

      console.log(
        `⏰ [onPostSubmit] Timer für ${postId} in ${waitTimeSeconds} Sekunden gestartet (JobID: ${jobId}).`
      );
    } catch (error) {
      console.error(`🛑 [onPostSubmit] Kritischer Fehler: ${String(error)}`);
      res.status(500).json({ status: 'error' });
      return;
    }

    res.json({ status: 'ok' });
  }
);

// ---------------------------------------------------------
// 2. SCHEDULER: postCommentJob, Sticky & Lock
// ---------------------------------------------------------
router.post<
  string,
  never,
  TaskResponse,
  TaskRequest<{ postId: T3; texts: string[] }>
>('/internal/scheduler/post-comment-job', async (req, res) => {
  const postId = req.body.data?.postId;
  const textsToPost = req.body.data?.texts ?? [];

  if (!postId || !context.subredditName || textsToPost.length === 0) {
    console.log('🛑 [postCommentJob] Fehlende PostID oder Subreddit-Kontext.');
    res.status(400).json({});
    return;
  }

  const redisKey = `state_${postId}`;
  const processingKey = `processing_${postId}`;
  const processingToken = randomUUID();
  const lockResult = await redis.set(processingKey, processingToken, {
    nx: true,
    expiration: new Date(Date.now() + 5 * 60 * 1000),
  });
  if (lockResult !== 'OK') {
    console.log(`⏭️ [postCommentJob] Job für ${postId} läuft bereits.`);
    res.json({});
    return;
  }

  try {
    const stateRaw = await redis.get(redisKey);
    if (!stateRaw) {
      console.log(`⏭️ [postCommentJob] Status für ${postId} wurde entfernt.`);
      res.json({});
      return;
    }

    const state = JSON.parse(stateRaw) as CommentState;
    if (
      state.status === 'posted' ||
      state.status === 'partial' ||
      state.status === 'failed'
    ) {
      res.json({});
      return;
    }

    const fullPost = await reddit.getPostById(postId);
    if (!fullPost) {
      console.log(`🛑 [postCommentJob] Post ${postId} existiert nicht mehr.`);
      await redis.del(redisKey);
      res.json({});
      return;
    }

    // Flair Check vor dem Posten
    const currentFlair = fullPost.flair?.text;
    const excludedFlairsConfig =
      ((await settings.get('excludedFlairs')) as string) ?? '';

    if (isFlairExcluded(currentFlair, excludedFlairsConfig)) {
      console.log(
        `⏭️ [postCommentJob] Post ${postId} Flair wurde nachträglich auf "${currentFlair ?? ''}" geändert. Abbruch.`
      );
      await redis.del(redisKey);
      res.json({});
      return;
    }

    const pinComment = ((await settings.get('pinComment')) as boolean) ?? true;
    const lockComment =
      ((await settings.get('lockComment')) as boolean) ?? false;
    const postedCommentIds: T1[] = [];
    const failures: unknown[] = [];

    for (let i = 0; i < textsToPost.length; i++) {
      const text = textsToPost[i];
      if (!text) continue;

      if (!(await redis.get(redisKey))) {
        console.log(
          `⏭️ [postCommentJob] Bearbeitung von ${postId} wegen Flair-Ausschluss abgebrochen.`
        );
        break;
      }

      let commentInstance: CommentModel | null = null;
      let commentId: T1 | null = null;

      try {
        commentInstance = await reddit.submitComment({
          id: postId,
          text: text,
        });
        commentId = commentInstance.id as T1;
      } catch (error) {
        if (String(error).includes('RatelimitError')) {
          console.log(
            '⏳ [postCommentJob] Rate Limit erreicht! Pausiere für 6 Sekunden...'
          );
          await sleep(6000);
          try {
            commentInstance = await reddit.submitComment({
              id: postId,
              text: text,
            });
            commentId = commentInstance.id as T1;
          } catch (retryError) {
            console.error(
              `🛑 [postCommentJob] Retry fehlgeschlagen: ${String(retryError)}`
            );
            failures.push(retryError);
          }
        } else {
          console.error(
            `🛑 [postCommentJob] Fehler beim Posten des Kommentars: ${String(error)}`
          );
          failures.push(error);
        }
      }

      if (commentId && commentInstance) {
        postedCommentIds.push(commentId);
        console.log(
          `💬 [postCommentJob] Kommentar ${commentId} auf ${postId} gepostet.`
        );

        // Kommentar anpinnen (distinguish & sticky)
        if (pinComment) {
          try {
            await commentInstance.distinguish(true);
            console.log(
              `📌 [postCommentJob] Kommentar ${commentId} erfolgreich als Sticky angepinnt.`
            );
          } catch (pinErr) {
            console.error(
              `🛑 [postCommentJob] Fehler beim Pinnen des Kommentars ${commentId}: ${String(pinErr)}`
            );
            failures.push(pinErr);
          }
        }

        // Kommentar sperren (lock)
        if (lockComment) {
          try {
            await commentInstance.lock();
            console.log(
              `🔒 [postCommentJob] Kommentar ${commentId} erfolgreich gesperrt (Locked).`
            );
          } catch (lockErr) {
            console.error(
              `🛑 [postCommentJob] Fehler beim Sperren des Kommentars ${commentId}: ${String(lockErr)}`
            );
            failures.push(lockErr);
          }
        }
      }

      if (i < textsToPost.length - 1) {
        await sleep(2500);
      }
    }

    if (!(await redis.get(redisKey))) {
      await Promise.all(
        postedCommentIds.map((commentId) => reddit.remove(commentId, false))
      );
      res.json({});
      return;
    }

    const latestPost = await reddit.getPostById(postId);
    const latestExcludedFlairs =
      ((await settings.get('excludedFlairs')) as string) ?? '';
    if (isFlairExcluded(latestPost.flair?.text, latestExcludedFlairs)) {
      await Promise.all(
        postedCommentIds.map((commentId) => reddit.remove(commentId, false))
      );
      await redis.del(redisKey);
      res.json({});
      return;
    }

    if (postedCommentIds.length > 0) {
      const newState: CommentState = {
        status: failures.length > 0 ? 'partial' : 'posted',
        commentIds: postedCommentIds,
      };
      const stateResult = await redis.set(redisKey, JSON.stringify(newState), {
        xx: true,
        expiration: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });
      if (stateResult !== 'OK') {
        await Promise.all(
          postedCommentIds.map((commentId) => reddit.remove(commentId, false))
        );
        res.json({});
        return;
      }
      console.log(
        `💬 [postCommentJob] Status für ${postedCommentIds.length} Kommentar(e) in Redis gesichert.`
      );
    } else if (failures.length > 0) {
      const newState: CommentState = {
        status: 'failed',
        commentIds: [],
        errorCount: failures.length,
      };
      await redis.set(redisKey, JSON.stringify(newState), {
        xx: true,
        expiration: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });
    } else {
      await redis.del(redisKey);
    }

    if (failures.length > 0) {
      res.status(500).json({});
      return;
    }
  } catch (error) {
    console.error(
      `🛑 [postCommentJob] Kritischer Fehler im Scheduler: ${String(error)}`
    );
    res.status(500).json({});
    return;
  } finally {
    try {
      if ((await redis.get(processingKey)) === processingToken) {
        await redis.del(processingKey);
      }
    } catch (error) {
      console.error(
        `🛑 [postCommentJob] Fehler beim Freigeben der Sperre für ${postId}: ${String(error)}`
      );
    }
  }

  res.json({});
});

// ---------------------------------------------------------
// 3. TRIGGER: onPostFlairUpdate
// ---------------------------------------------------------
router.post<string, never, TriggerResponse, OnPostFlairUpdateRequest>(
  '/internal/triggers/on-post-flair-update',
  async (req, res) => {
    const post = req.body.post;

    if (!post || !context.subredditName) {
      res.json({ status: 'ignored' });
      return;
    }

    const postId = post.id as T3;
    const redisKey = `state_${postId}`;

    try {
      const fullPost = await reddit.getPostById(postId);
      if (!fullPost) {
        res.json({ status: 'ignored' });
        return;
      }

      const newFlair = fullPost.flair?.text;
      const excludedFlairsConfig =
        ((await settings.get('excludedFlairs')) as string) ?? '';

      if (isFlairExcluded(newFlair, excludedFlairsConfig)) {
        const existingStateRaw = await redis.get(redisKey);
        if (!existingStateRaw) {
          res.json({ status: 'ok' });
          return;
        }

        const state = JSON.parse(existingStateRaw) as CommentState;
        if (state.status === 'waiting') {
          await scheduler.cancelJob(state.jobId);
          console.log(
            `🗑️ [onPostFlairUpdate] Timer ${state.jobId} für ${postId} abgebrochen (Flair-Ausschluss: "${newFlair ?? ''}").`
          );
        }

        const latestStateRaw = await redis.get(redisKey);
        if (!latestStateRaw) {
          res.json({ status: 'ok' });
          return;
        }

        const latestState = JSON.parse(latestStateRaw) as CommentState;
        if (
          latestState.status === 'posted' ||
          latestState.status === 'partial' ||
          latestState.status === 'failed'
        ) {
          for (const commentId of latestState.commentIds) {
            await reddit.remove(commentId, false);
            console.log(
              `🗑️ [onPostFlairUpdate] Kommentar ${commentId} auf ${postId} gelöscht (Flair-Ausschluss: "${newFlair ?? ''}").`
            );
          }
        }

        await redis.del(redisKey);
        console.log(
          `🗑️ [onPostFlairUpdate] Redis-Status für ${postId} bereinigt.`
        );
      }
    } catch (error) {
      console.error(
        `🛑 [onPostFlairUpdate] Fehler beim Aufräumen: ${String(error)}`
      );
      res.status(500).json({ status: 'error' });
      return;
    }

    res.json({ status: 'ok' });
  }
);

app.use(router);
const server = createServer(app);
server.on('error', (err: Error) =>
  console.error(`🛑 [Server] Fehler: ${err.stack ?? err.message}`)
);
server.listen(getServerPort());

export default app;
