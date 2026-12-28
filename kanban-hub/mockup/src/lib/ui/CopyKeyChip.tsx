import { Check, Copy } from "lucide-react";

export function CopyKeyChip(props: {
  cardKey: string;
  copied: boolean;
  color: string;
  onCopy: (e: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      className="chip chip-btn"
      style={{ color: props.color }}
      title="Copy key"
      aria-label={`Copy key ${props.cardKey}`}
      onClick={props.onCopy}
    >
      {props.copied ? (
        <>
          <Check size={11} /> Copied
        </>
      ) : (
        <>
          {props.cardKey}
          <Copy size={10} className="copy-ic" />
        </>
      )}
    </button>
  );
}
