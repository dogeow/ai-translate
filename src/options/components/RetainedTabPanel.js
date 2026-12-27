import { createElement, useEffect, useState } from "react";

/** 首次访问才挂载内容，访问后保留草稿和已加载的数据。 */
export function RetainedTabPanel({ active, children, ...props }) {
  const [hasVisited, setHasVisited] = useState(active);

  useEffect(() => {
    if (active) setHasVisited(true);
  }, [active]);

  return createElement(
    "div",
    { ...props, hidden: !active },
    active || hasVisited ? children : null,
  );
}
