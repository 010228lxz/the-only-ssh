import { compare } from "./textDiff";
self.onmessage = ({ data }) => self.postMessage(compare(data.left, data.right, data.ignore));
