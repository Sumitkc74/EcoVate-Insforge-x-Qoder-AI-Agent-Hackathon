/**
 * Gemini model for every EcoVate AI call (vision, material guess,
 * DIY generation, detail check, verification).
 *
 * Set GEMINI_MODEL in the deployment environment (Vercel) to switch
 * models without a code change; a redeploy picks it up. The default
 * preserves the previous hard-coded model.
 */
export const GEMINI_MODEL =
  process.env.GEMINI_MODEL?.trim() || 'gemini-3.8-flash';
