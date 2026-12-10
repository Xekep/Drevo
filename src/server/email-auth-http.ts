import type { IncomingMessage, ServerResponse } from "node:http";
import { environmentSmtpConfiguration, smtpSender, type EmailSender } from "./email-sender.ts";
import type { createAuth } from "./auth.ts";
import type { StoreDatabase } from "./store-database.ts";
import {
  emailCredentials,
  EmailDeliveryFailure,
  InvalidEmailCredential,
  StaleEmailSession,
  StaleOAuthSession,
} from "./email-credentials.ts";
import { isSameOriginRequest } from "./same-origin.ts";
import {
  createRequestLimiter,
  requestClientKey,
} from "./request-rate-limit.ts";
import { postgresEmailRateLimit } from "./postgres-email-rate-limit.ts";
import { archivePagePath } from "../domain/archive-context.ts";
import { emailLoginNeedsCaptcha, EmailCaptchaUnavailable, verifyEmailCaptcha, type EmailCaptchaConfiguration } from "./email-captcha.ts";
import type { EmailCaptchaChallenge } from "../shared/email-auth-settings.ts";

function configuredSender(): EmailSender | null {
  const { SMTP_HOST, SMTP_PORT, SMTP_FROM, SMTP_USER, SMTP_PASSWORD } =
    process.env;
  if (!SMTP_HOST || !SMTP_PORT || !SMTP_FROM || !SMTP_USER || !SMTP_PASSWORD)
    return null;
  return smtpSender(environmentSmtpConfiguration());
}

export function emailAuthHttp(
  db: StoreDatabase,
  auth: Awaited<ReturnType<typeof createAuth>>,
  origin?: string,
  sender: EmailSender | null = process.env.EMAIL_AUTH_ENABLED === "1"
    ? configuredSender()
    : null,
  configuration?: () => Promise<{ enabled: boolean; sender: EmailSender | null; captcha?: EmailCaptchaConfiguration }>,
  primaryArchiveId?: string,
) {
  const enabled =
    process.env.EMAIL_AUTH_ENABLED === "1" &&
    db.kind === "postgres" &&
    !!db.postgresTransaction &&
    !!origin &&
    !!sender;
  const credentials = enabled ? emailCredentials(db, sender!, origin!) : null;
  const sharedLimit = enabled ? postgresEmailRateLimit(db) : null;
  const ipLimit = createRequestLimiter({ limit: 25, windowMs: 10 * 60_000 });
  const addressLimit = createRequestLimiter({
    limit: 8,
    windowMs: 10 * 60_000,
  });
  const registrationRequested = {
    message: "Если адрес доступен, письмо с подтверждением отправлено.",
  };
  const resetRequested = {
    message: "Если адрес зарегистрирован, письмо отправлено.",
  };
  const json = (res: ServerResponse, status: number, data: unknown) => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    });
    res.end(JSON.stringify(data));
    return true;
  };

  async function input(req: IncomingMessage) {
    if (!req.headers["content-type"]?.startsWith("application/json"))
      throw new InvalidEmailCredential("Ожидается JSON.");
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > 8192)
        throw new InvalidEmailCredential("Запрос слишком большой.");
      chunks.push(Buffer.from(chunk));
    }
    try {
      const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error();
      return value as Record<string, unknown>;
    } catch {
      throw new InvalidEmailCredential("Некорректный JSON.");
    }
  }

  return {
    enabled,
    async isEnabled() {
      if (!configuration) return enabled;
      const current = await configuration();
      return current.enabled && !!current.sender && db.kind === "postgres" && !!db.postgresTransaction && !!origin;
    },
    async handle(req: IncomingMessage, res: ServerResponse, url: URL) {
      if (!url.pathname.startsWith("/api/auth/email/")) return false;
      const current = configuration ? await configuration() : null;
      const requestEnabled = current?.enabled && !!current.sender && db.kind === "postgres" && !!db.postgresTransaction && !!origin;
      const requestCredentials = configuration
        ? requestEnabled ? emailCredentials(db, current!.sender!, origin!) : null
        : credentials;
      if (!requestCredentials)
        return json(res, 503, { error: "Вход по почте пока не настроен." });
      if (req.method !== "POST")
        return json(res, 405, { error: "Метод не поддерживается." });
      if (!isSameOriginRequest(req, origin))
        return json(res, 403, { error: "Недопустимый источник запроса." });
      const peer = req.socket.remoteAddress || "";
      const proxied =
        peer === "127.0.0.1" || peer === "::1" || peer === "::ffff:127.0.0.1";
      const client = requestClientKey(
        proxied ? req.headers["x-real-ip"] : undefined,
        peer,
      );
      const captcha = current?.captcha;
      if (!ipLimit.allow(client))
        return json(res, 429, {
          error: "Слишком много попыток. Повторите позже.",
        });
      try {
        const body = await input(req);
        const address =
          typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
        if (address && !addressLimit.allow(address))
          return json(res, 429, {
            error: "Слишком много попыток. Повторите позже.",
          });
        if (!(await (sharedLimit || postgresEmailRateLimit(db)).allow(client, address)))
          return json(res, 429, {
            error: "Слишком много попыток. Повторите позже.",
          });
        if (captcha?.enabled) {
          const protectedRequest = url.pathname === "/api/auth/email/register" ||
            url.pathname === "/api/auth/email/reset/request" ||
            (url.pathname === "/api/auth/email/login" && await emailLoginNeedsCaptcha(db, client));
          if (protectedRequest && !(await verifyEmailCaptcha(captcha, body.captchaToken, client, origin!)))
            return json(res, 403, { error: "Подтвердите, что вы не робот.", captchaRequired: true, siteKey: captcha.siteKey } satisfies EmailCaptchaChallenge & { error: string });
        }
        if (url.pathname === "/api/auth/email/register") {
          await requestCredentials.requestRegistration({
            email: body.email,
            name: body.name,
            password: body.password,
          });
          return json(res, 202, registrationRequested);
        }
        if (url.pathname === "/api/auth/email/verify") {
          const account = await requestCredentials.verifyRegistration(body.token);
          await auth.issueAccountSession(req, res, account.accountId, account.passwordHash);
          return json(res, 200, { archiveId: account.archiveId,
            path: archivePagePath(account.archiveId, "/tree", primaryArchiveId) });
        }
        if (url.pathname === "/api/auth/email/login") {
          const account = await requestCredentials.login({
            email: body.email,
            password: body.password,
          });
          await auth.issueAccountSession(
            req,
            res,
            account.accountId,
            account.passwordHash,
          );
          const selected = await auth.selectedArchive(req, account.accountId);
          const archiveId = selected ?? account.archiveId;
          return json(res, 200, {
            archiveId,
            ...(archiveId ? {
              path: selected ? "/tree" : archivePagePath(archiveId, "/tree", primaryArchiveId),
            } : {}),
            account: true,
          });
        }
        if (url.pathname === "/api/auth/email/reset/request") {
          await requestCredentials.requestReset(body.email);
          return json(res, 202, resetRequested);
        }
        if (url.pathname === "/api/auth/email/reset/complete") {
          await requestCredentials.resetPassword(body.token, body.password);
          return json(res, 200, { message: "Пароль изменён. Войдите заново." });
        }
        if (url.pathname === "/api/auth/email/password/change") {
          const session = await auth.accountSession(req);
          if (!session)
            return json(res, 401, { error: "Сначала войдите в аккаунт." });
          const revoked = await requestCredentials.changePassword(
            session.accountId,
            session.tokenHash,
            body.currentPassword,
            body.newPassword,
          );
          return json(res, 200, {
            changed: true,
            revokedSessions: revoked,
          });
        }
        if (url.pathname === "/api/auth/email/link/request") {
          const session = await auth.accountSession(req);
          if (!session)
            return json(res, 401, { error: "Сначала войдите в аккаунт." });
          if (!(await auth.recentOAuthSession(req)))
            return json(res, 403, {
              error: "Для подключения почты снова войдите через Яндекс или VK.",
            });
          await requestCredentials.requestLink(
            session.accountId,
            {
              email: body.email,
              password: body.password,
            },
            session.tokenHash,
          );
          return json(res, 202, {
            message: "Если адрес доступен, письмо с подтверждением отправлено.",
          });
        }
        if (url.pathname === "/api/auth/email/link/verify") {
          const session = await auth.accountSession(req);
          if (!session)
            return json(res, 401, {
              error: "Войдите в исходный аккаунт и снова откройте ссылку.",
            });
          if (!(await auth.recentOAuthSession(req)))
            return json(res, 403, {
              error:
                "Снова войдите через Яндекс или VK и откройте ссылку из письма.",
            });
          await requestCredentials.verifyLink(
            session.accountId,
            body.token,
            session.tokenHash,
          );
          return json(res, 200, { linked: true });
        }
        return json(res, 404, { error: "Неизвестный запрос." });
      } catch (error) {
        if (error instanceof EmailCaptchaUnavailable)
          return json(res, 503, { error: error.message });
        if (error instanceof EmailDeliveryFailure) {
          // Both anonymous routes promise the same answer regardless of
          // whether the address exists. Delivery failure must not turn that
          // answer into an account-existence signal.
          console.error("email_delivery_failed", url.pathname);
          if (url.pathname === "/api/auth/email/register")
            return json(res, 202, registrationRequested);
          if (url.pathname === "/api/auth/email/reset/request")
            return json(res, 202, resetRequested);
        }
        if (error instanceof StaleEmailSession)
          return json(res, 401, { error: error.message });
        if (error instanceof StaleOAuthSession)
          return json(res, 403, { error: error.message });
        if (error instanceof InvalidEmailCredential)
          return json(res, url.pathname.endsWith("/login") ? 401 : 400, {
            error: error.message,
          });
        throw error;
      }
    },
  };
}
