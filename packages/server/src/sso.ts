/** Signing in with a company account, over OpenID Connect: Google, Okta, Entra ID, Keycloak and others. */
import * as oidc from 'openid-client';

export interface SsoSettings {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Where people reach this server, without a slash at the end. */
  publicUrl: string;
  /** Asked for besides `openid email`, such as `groups` with Okta. */
  scopes?: string[];
  /** The claim that lists someone's groups. Without it, groups are not read. */
  groupsClaim?: string;
  /** Only for tests: allows an issuer without HTTPS. */
  insecure?: boolean;
}

/** What has to be the same when the browser comes back. Kept in a signed cookie meanwhile. */
export interface Attempt {
  state: string;
  nonce: string;
  verifier: string;
  next: string;
}

export class Sso {
  readonly #settings: SsoSettings;
  #client: Promise<oidc.Configuration> | undefined;

  constructor(settings: SsoSettings) {
    this.#settings = settings;
  }

  get callback(): string {
    return `${this.#settings.publicUrl}/login/callback`;
  }

  /** Asked for at the first sign-in, so that the server starts while the provider is away. */
  #configuration(): Promise<oidc.Configuration> {
    const { issuer, clientId, clientSecret, insecure } = this.#settings;
    this.#client ??= oidc
      .discovery(new URL(issuer), clientId, clientSecret, undefined, {
        execute: insecure ? [oidc.allowInsecureRequests] : [],
      })
      .catch((error) => {
        this.#client = undefined;
        throw error;
      });
    return this.#client;
  }

  async begin(next: string): Promise<{ url: string; attempt: Attempt }> {
    const attempt = {
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      verifier: oidc.randomPKCECodeVerifier(),
      next,
    };
    const url = oidc.buildAuthorizationUrl(await this.#configuration(), {
      redirect_uri: this.callback,
      scope: ['openid', 'email', ...(this.#settings.scopes ?? [])].join(' '),
      state: attempt.state,
      nonce: attempt.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(attempt.verifier),
      code_challenge_method: 'S256',
    });
    return { url: url.href, attempt };
  }

  /** Who signed in. Throws when anything about the answer is off. */
  async finish(query: string, { state, nonce, verifier }: Attempt): Promise<{ email: string; groups: string[] }> {
    const tokens = await oidc.authorizationCodeGrant(await this.#configuration(), new URL(`${this.callback}${query}`), {
      expectedState: state,
      expectedNonce: nonce,
      pkceCodeVerifier: verifier,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    const [email, verified] = [claims?.email, claims?.email_verified];
    if (typeof email !== 'string' || !email.includes('@')) throw new Error('The provider sent no email address');
    if (verified === false) throw new Error('The email address is not verified with the provider');
    const { groupsClaim } = this.#settings;
    const groups = groupsClaim ? claims?.[groupsClaim] : [];
    // Some providers leave it out for someone who is in many.
    if (groups === undefined) console.warn(`The provider sent no ${groupsClaim} for someone who signed in, so they count as in no group`);
    return { email: email.toLowerCase(), groups: [groups ?? []].flat().filter((group) => typeof group === 'string') };
  }
}
