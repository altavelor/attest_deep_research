import { FETCH_IMAGES_TOOL } from "@core/agent";

export const VIEW_IMAGES_RULE =
  `To see an image listed in a result, or one at a public address, call ${FETCH_IMAGES_TOOL}; ` +
  `the picture arrives in the next message. Look at a picture before describing it or choosing ` +
  `a crop, and request only the pictures that matter: a run may view a limited number.`;
