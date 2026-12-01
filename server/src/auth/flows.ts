/** The sign-in steps that are throttled. Each has its own budget. */
export const AuthFlow = {
  SignInMagicLink: 'sign-in-magic-link',
  MagicLinkVerify: 'magic-link-verify',
  VerifyOneTimeToken: 'verify-one-time-token',
  PairSso: 'pair-sso',
} as const;
export type AuthFlow = (typeof AuthFlow)[keyof typeof AuthFlow];
