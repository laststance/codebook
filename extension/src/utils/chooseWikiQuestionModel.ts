import type { WikiModelChoice } from './storedWikiConversation'

/** What the choice reads of an editor's model. */
type OfferedModel = { id: string; name: string; vendor: string }

/** One entry of the editor's list of models. */
type ModelItem<Model> = { label: string; description: string; model: Model }

/**
 * Chooses the editor's model for a question on the Wiki page: the one the learner picked for this conversation, else the one that chooses by itself (id `auto` or name `Auto`, and nothing like it) when the editor offers it, else the one they pick now.
 *
 * Why the vendor counts: two providers can offer a model of the same id, and the source must go to the one the learner chose. A choice the editor does not offer any more is asked for again and not replaced.
 * Called by the reader's question callback in `extension.ts` for an editor that offers models.
 *
 * @param models - The models the editor offers; at least one.
 * @param conversation - The conversation, which keeps a picked model until **Clear conversation**.
 * @param pick - Shows the editor's list.
 * @returns The model.
 * @throws When the learner closed the list without a choice.
 * @example await chooseWikiQuestionModel([auto, gpt], conversation, pick) // => auto, and `pick` is not called
 */
export async function chooseWikiQuestionModel<Model extends OfferedModel>(
  models: readonly Model[],
  conversation: { model: WikiModelChoice | undefined },
  pick: (
    items: ModelItem<Model>[],
  ) => PromiseLike<ModelItem<Model> | undefined>,
): Promise<Model> {
  const chosen = conversation.model
  const known = chosen
    ? models.find(
        ({ vendor, id }) => vendor === chosen.vendor && id === chosen.id,
      )
    : models.find(({ id, name }) => id === 'auto' || name === 'Auto')
  if (known) return known
  const picked = await pick(
    models.map((model) => ({
      label: model.name,
      description: model.vendor,
      model,
    })),
  )
  if (!picked)
    throw new Error('No editor model was selected for this Wiki question.')
  const { vendor, id } = picked.model
  conversation.model = { vendor, id }
  return picked.model
}
