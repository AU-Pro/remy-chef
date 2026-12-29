import { randomUUID } from "node:crypto"
import {
  discoverAuthorizationServerMetadata, exchangeAuthorization, registerClient, startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js"
import type { AuthorizationServerMetadata } from "@modelcontextprotocol/sdk/shared/auth.js"
import type { DB } from "../db"
import { localEnvironment, T3Error, timeoutMs } from "./t3-cli"
import { runtimeOrigin } from "./t3-projects"

type LocalT3 = { origin: string; environment: string; expires: number }
type Grant = LocalT3 & { token: string }
type Challenge = LocalT3 & {
  state: string
  redirectUri: string
  codeVerifier: string
  clientId: string
  metadata: AuthorizationServerMetadata
}

// The local server holds one sign-in in progress and one short-lived credential.
// Neither belongs in the database, activity feed, or browser storage.
const challenges = new WeakMap<DB, Challenge>()
const grants = new WeakMap<DB, Grant>()
const scope = "orchestration:read orchestration:operate"

function localFetch(url: string | URL, options?: RequestInit) {
  return fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(timeoutMs()) })
}

export async function authorizeImages(db: DB, redirectUri: string) {
  const origin = runtimeOrigin()
  const environment = localEnvironment(null)
  try {
    const metadata = await discoverAuthorizationServerMetadata(origin, { fetchFn: localFetch })
    if (metadata?.issuer !== origin || metadata.registration_endpoint !== origin + "/oauth/mcp/register" ||
        metadata.authorization_endpoint !== origin + "/oauth/mcp/authorize" ||
        metadata.token_endpoint !== origin + "/oauth/mcp/token")
      throw new T3Error("本机 T3 没有提供可核对的附件授权地址")
    const { client_id } = await registerClient(origin, {
      metadata, fetchFn: localFetch, clientMetadata: {
        client_name: "Remy", redirect_uris: [redirectUri], token_endpoint_auth_method: "none",
        grant_types: ["authorization_code"], response_types: ["code"],
      },
    })
    const state = randomUUID()
    const { authorizationUrl, codeVerifier } = await startAuthorization(origin, {
      metadata, clientInformation: { client_id }, redirectUrl: redirectUri, state, scope, resource: origin + "/mcp",
    })
    challenges.set(db, {
      state, codeVerifier, clientId: client_id, metadata, origin, environment, redirectUri,
      expires: Date.now() + 10 * 60_000,
    })
    return authorizationUrl.href
  } catch (error) {
    if (error instanceof T3Error) throw error
    throw new T3Error("无法向本机 T3 注册 Remy，请检查本机连接并重试")
  }
}

export async function completeImageAuthorization(db: DB, redirectUri: string, query: URLSearchParams) {
  const challenge = challenges.get(db)
  if (!challenge || challenge.state !== query.get("state") || challenge.redirectUri !== redirectUri)
    throw new T3Error("授权链接已使用或不匹配，请从 Remy 重新授权")
  challenges.delete(db)
  const { origin, environment, metadata, clientId, codeVerifier } = challenge
  const code = query.get("code")
  if (!code || query.has("error")) throw new T3Error("未批准图片派发，请返回 Remy 重新授权")
  if (challenge.expires <= Date.now() || query.get("iss") !== origin || runtimeOrigin() !== origin)
    throw new T3Error("授权已过期或本机 T3 地址不符，请从 Remy 重新授权")
  localEnvironment(environment)
  const token = await exchangeAuthorization(origin, {
    metadata, clientInformation: { client_id: clientId }, authorizationCode: code,
    codeVerifier, redirectUri, resource: origin + "/mcp", fetchFn: localFetch,
  }).catch(() => { throw new T3Error("T3 授权码失效，请返回 Remy 重新授权") })
  const scopes = token.scope?.split(/\s+/)
  if (token.token_type.toLowerCase() !== "bearer" || !token.expires_in ||
      !scope.split(" ").every((item) => scopes?.includes(item)))
    throw new T3Error("请返回 Remy 重新授权，并在 T3 选择允许读取和操作")
  grants.set(db, { origin, environment, token: token.access_token, expires: Date.now() + token.expires_in * 1000 })
}

export function imageGrant(db: DB) {
  const grant = grants.get(db)
  if (!grant || grant.expires <= Date.now() || grant.origin !== runtimeOrigin())
    throw new T3Error("请先授权本机 T3 读取和操作会话。授权过期后需要重新授权。")
  localEnvironment(grant.environment)
  return grant
}

export function revokeImageGrant(db: DB, grant: Grant) {
  if (grants.get(db) === grant) grants.delete(db)
}
