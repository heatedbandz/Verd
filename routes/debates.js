// Debates (Thread 2). A stub: while FEATURE_DEBATES is off this file is never downloaded and /debates shows the
// not-found screen (router.js). Thread 2 replaces this file; the export shape is the contract.
export default {
  mount(root){
    const h = document.createElement("h1"); h.className = "nf-h"; h.textContent = "Debates";
    root.append(h);
  },
  unmount(){}
};
