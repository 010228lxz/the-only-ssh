import { AppButton } from "./AppButton";
import { useRef } from "react";
import { ArrowRight } from "lucide-react";

import { useDiff, marked } from "./TextDiff";

type Props = { remote: string; local: string; change: (value: string) => void; accept: () => void };

export default function DraftComparison({ remote, local, change, accept }: Props) {
  const original = useRef(local);
  const blocks = useDiff(remote, local);
  return (
    <section className="draft-comparison" aria-label="Compare remote file and draft">
      <div className="draft-summary">
        <span>
          The remote file changed. Use the arrows to copy server changes into your draft. Review before saving.
        </span>
        {local !== original.current && (
          <AppButton quiet className="btn-mini" onClick={() => change(original.current)}>
            Reset merge
          </AppButton>
        )}
        <AppButton className="btn-mini" onClick={accept}>
          Edit merged draft
        </AppButton>
      </div>
      <div className="draft-headings">
        <b>Server now</b>
        <b>Your draft</b>
      </div>
      <div className="draft-rows" tabIndex={0}>
        {!blocks && <p>Comparing…</p>}
        {blocks?.map(({ left, right, changed, b: start }, index) => (
          <div key={index} className={changed ? "different" : ""}>
            <pre>{marked(blocks[index], false)}</pre>
            <div>
              {changed && (
                <AppButton quiet
                  className="icon-btn"
                  title="Use server change"
                  onClick={() => change(local.slice(0, start) + left + local.slice(start + right.length))}
                >
                  <ArrowRight />
                </AppButton>
              )}
            </div>
            <pre>{marked(blocks[index], true)}</pre>
          </div>
        ))}
      </div>
    </section>
  );
}
