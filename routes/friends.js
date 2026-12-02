// Friends (Thread 3). A stub: while FEATURE_FRIENDS is off this file is never downloaded and /friends shows the
// not-found screen (router.js). Thread 3 replaces this file; the export shape is the contract. Friends content is
// private to friends: nothing from here may reach a share link, search, a ranking or an analytics export.
export default {
  mount(root){
    const h = document.createElement("h1"); h.className = "nf-h"; h.textContent = "Friends";
    root.append(h);
  },
  unmount(){}
};
