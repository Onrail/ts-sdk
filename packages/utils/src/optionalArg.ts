import type { RoArray } from "./typing.js";

//an optional argument whose type parameter sees whether it was passed: `...x: OptionalArg<T>`.
//  With `x?: T`, a passed `X | undefined` infers T = X - the `?` absorbs the undefined - so a
//  result computed from T claims X even when undefined came in; `[T]` has nothing to absorb it,
//  so T takes the undefined, or rejects it where its constraint does. Rest is the arguments after
//  it, so trailing optionals nest: OptionalArg<A, OptionalArg<B>>
//T gets no default where tsc can infer T from the type a call's result is expected to have (a
//  variable's annotation, a declared return type). tsc uses a default only when it has nothing
//  to infer T from (by design, TS#56108), and without the argument it infers T from that type:
//    const f = <T extends X | undefined = undefined>(...x: OptionalArg<T>): R<T> => …;
//    const r: R<X> = f(); //no error: T = X, although nothing was passed
//  So the function is declared without a default and exported as an overload list (an
//  intersection of function types is one). Its first signature has no T, and a call without
//  the argument resolves to it:
//    const _f = <T extends X | undefined>(...x: OptionalArg<T>): R<T> => …;
//    export const f: typeof _f<undefined> & typeof _f = _f;
//    const r: R<X> = f(); //error: f() is an R<undefined>
//  For an options record, where a missing argument means `{}`, the first signature is written
//  by hand. `typeof _f<{}>` would accept any record held in a variable, since every record is
//  assignable to `{}`, and return `R<{}>` for it:
//    export const f: (() => R<{}>) & typeof _f = _f;
//  That annotation holds where _f declares its result as an alias over the options, from which
//  tsc infers them. Where the result is inferred, tsc relates _f to the first signature with the
//  options at their constraint, whose result is not `R<{}>`, and the export is asserted:
//    export const f = _f as (() => R<{}>) & typeof _f;
//  A function with two optional arguments, `...x: OptionalArg<T, OptionalArg<U>>`, has three
//  signatures: for neither argument, for the first alone, and for both. The middle one takes
//  the first argument as `...x: OptionalArg<T>` and not as `x: T`, because a caller that
//  forwards its own optional argument writes `g(...x)`, and a spread OptionalArg does not match
//  a plain parameter. The call would then resolve to the last signature, where tsc has nothing
//  to infer U from and takes U's constraint:
//    export const g:
//      & typeof _g<undefined, undefined>
//      & (<T extends X | undefined>(...x: OptionalArg<T>) => ReturnType<typeof _g<T, undefined>>)
//      & typeof _g = _g;
export type OptionalArg<T, Rest extends RoArray = []> = [T, ...Rest] | [];

//the argument as its type parameter - forwarding the rest whole (`...x`) needs neither. A
//  destructured `[x]` reads as `T | undefined`, which loses what the tuple union knew; the cast
//  restores it: the empty list stands for an argument left out, which T admits unless a caller
//  instantiated it explicitly without passing one. Not for a parameter with a default in place
//  of undefined, whose omission leaves the value undefined while T is the default
export const argOf = <T, R extends RoArray>(args: OptionalArg<T, R>): T => args[0] as T;

//the arguments after the first, as their own optional list
export const restOf = <T, R extends RoArray>(args: OptionalArg<T, R>): R | [] =>
  args.slice(1) as unknown as R | [];
