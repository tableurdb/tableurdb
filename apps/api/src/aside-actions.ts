/**
 * What a save still asks of the actions it sets aside. The runs pass over
 * them, so nothing they lack holds the automation back: a field gone since,
 * scripts turned off. But an automation is kept from whoever does not read
 * every field it names (`readsWhole`): saved without a look, an action set
 * aside would tell a field hidden from its author, by the automation that
 * leaves their list, from a name that no field bears.
 */
import { isDeepStrictEqual } from "node:util";
import {
  type AutomationAction,
  type AutomationStep,
  isAside,
} from "@tableurdb/core";

/** An action's steps, each list with the table whose rows it is about. */
function inside(
  action: AutomationAction,
  own: string,
  map: (steps: readonly AutomationStep[], about: string) => AutomationStep[],
): AutomationAction {
  if (action.type === "for_each") {
    return { ...action, actions: map(action.actions, action.tableId) };
  }
  if (action.type !== "branch") return action;
  return {
    ...action,
    then: map(action.then, own), // NOSONAR: a stored JSON key holding steps, never a function
    ...(action.otherwise ? { otherwise: map(action.otherwise, own) } : {}),
  };
}

/**
 * An action as it was written, to be compared: whether it is aside, whether
 * what follows goes on after it, and the marks a script is given say nothing
 * of the names in it.
 */
function written(action: AutomationAction): unknown {
  const bare = {
    ...action,
    aside: undefined,
    goOn: undefined,
    removed: undefined,
  };
  // Absent and undefined are one, as in the JSON it is stored as.
  return JSON.parse(JSON.stringify(bare));
}

function putBack<Action extends AutomationAction>(action: Action): Action {
  return { ...action, aside: undefined };
}

/**
 * The actions a save sets aside, as if they were not, without those the
 * automation `had` just so: whoever saves it reads it whole, and has read
 * their names there. What is not aside is left out, but for the condition or
 * the loop around a step that is.
 */
export function newlyAside(
  actions: readonly AutomationAction[],
  had: readonly AutomationAction[],
  tableId: string,
): AutomationAction[] {
  const known = had.map((action) => ({
    about: tableId,
    action: written(action),
  }));
  for (const action of had) {
    inside(action, tableId, (steps, about) => {
      known.push(...steps.map((step) => ({ about, action: written(step) })));
      return [];
    });
  }
  const isNew = (action: AutomationAction, about: string) => {
    const now = written(action);
    return !known.some(
      (one) => one.about === about && isDeepStrictEqual(one.action, now),
    );
  };
  return actions.flatMap((action) => {
    const whole = isAside(action);
    if (whole && !isNew(action, tableId)) return [];
    let found = whole;
    const looked = inside(action, tableId, (steps, about) => {
      const asked = steps.filter(
        (step) => (whole || isAside(step)) && isNew(step, about),
      );
      found ||= asked.length > 0;
      return asked.map(putBack);
    });
    return found ? [putBack(looked)] : [];
  });
}
