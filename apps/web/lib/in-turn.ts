/**
 * Runs each piece of work once those given before it have ended, whatever
 * came of them: of a choice taken and given back at once, the last one stays.
 */
export function inTurn(): <Result>(
  work: () => Promise<Result>,
) => Promise<Result> {
  let last: Promise<unknown> = Promise.resolve();
  return (work) => {
    const turn = last.then(work);
    last = turn.catch(() => undefined);
    return turn;
  };
}
