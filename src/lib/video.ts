// What the Video tab must refuse before it starts a job; the engine checks again.

export type VideoModelInfo = { label: string; image: boolean; imageOnly: boolean };

/** Why a clip cannot be made from this input, in words that say what to do; null when it can. */
export function videoProblem(m: VideoModelInfo | undefined, prompt: string, image: string): string | null {
  if (!m) return "Choose a video model.";
  if (m.imageOnly && !image) return `${m.label} animates a picture. Choose a starting picture.`;
  if (!prompt.trim() && !(m.image && image)) return m.image ? "Describe the clip, or choose a starting picture." : "Describe the clip.";
  return null;
}
