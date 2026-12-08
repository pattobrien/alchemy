import { groups } from "./conformance/cases.ts";
import { check } from "./conformance/run.ts";

// One part in eight of the library table: the parts run side by side.
check(groups.filter((_, index) => index % 8 === 1));
