// Types -----------------------------------------------------------------------
type ViewModelFromFn<TInput, TOutput, TContext> = [TContext] extends [void]
  ? (input: TInput) => TOutput
  : undefined extends TContext
    ? (input: TInput, context?: Exclude<TContext, undefined>) => TOutput
    : (input: TInput, context: TContext) => TOutput

/** Typed UI view-model contract pairing a pure `from` projection with optional query/helper methods. */
export type ViewModel<
  TInput,
  TOutput,
  TContext = void,
  TExtra extends Record<string, unknown> = Record<string, never>,
> = {
  readonly from: ViewModelFromFn<TInput, TOutput, TContext>
} & TExtra

// API -------------------------------------------------------------------------
/** Define a typed UI view model pairing a pure `from(...)` projection with colocated domain helpers. */
export function defineViewModel<
  TInput,
  TOutput,
  TContext = void,
  TExtra extends Record<string, unknown> = Record<string, never>,
>(spec: {
  from: ViewModelFromFn<TInput, TOutput, TContext>
  methods?: TExtra
}): ViewModel<TInput, TOutput, TContext, TExtra> {
  return {
    from: spec.from,
    ...(spec.methods as TExtra),
  }
}
