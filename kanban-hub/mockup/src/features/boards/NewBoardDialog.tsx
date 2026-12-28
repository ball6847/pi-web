import { useNavigate } from "react-router-dom";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useCreateBoard } from "../../lib/boards-data";
import { FormDialog } from "../../lib/ui/FormDialog";

const boardSchema = z.object({ name: z.string().min(2, "At least 2 characters") });
type BoardValues = z.infer<typeof boardSchema>;

export function NewBoardDialog(props: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const createBoardMut = useCreateBoard();
  const boardForm = useForm<BoardValues>({ resolver: zodResolver(boardSchema) });

  return (
    <FormDialog open={props.open} title="New board" onClose={props.onClose}>
      <form
        onSubmit={boardForm.handleSubmit((values) =>
          createBoardMut.mutate(values.name, {
            onSuccess: (data) => {
              props.onClose();
              navigate(`/board/${data.board.id}`);
            },
          }),
        )}
      >
        <input
          aria-label="Board name"
          placeholder="Board name (becomes the slug)"
          autoFocus
          {...boardForm.register("name")}
        />
        {boardForm.formState.errors.name && (
          <div className="login-error">{boardForm.formState.errors.name.message}</div>
        )}
        <div className="dialog-actions">
          <button type="button" className="ghost" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Create board
          </button>
        </div>
      </form>
    </FormDialog>
  );
}
