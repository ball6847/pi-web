import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";

export function FormDialog(props: {
  open: boolean;
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  return (
    <Dialog.Root open={props.open} onOpenChange={(open) => !open && props.onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim center" />
        <Dialog.Content className={props.wide ? "dialog config radix-dialog" : "dialog radix-dialog"}>
          <Dialog.Title className="dialog-title">{props.title}</Dialog.Title>
          {props.children}
          <Dialog.Close asChild>
            <button className="close dialog-close" aria-label="Close">
              <X size={16} />
            </button>
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
