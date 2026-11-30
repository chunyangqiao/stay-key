export default {
  rules: {
    "no-receiver-bind": {
      create(context) {
        return {
          CallExpression(node) {
            const { callee, arguments: args } = node;
            if (
              callee.type !== "MemberExpression" ||
              callee.computed ||
              callee.property.name !== "bind" ||
              callee.object.type !== "MemberExpression"
            ) {
              return;
            }
            const receiver = callee.object.object;
            if (receiver.type === "Identifier" && args[0]?.type === "Identifier") {
              if (receiver.name === args[0].name) {
                context.report({
                  node,
                  message: "Use a closure instead of binding a method to its receiver.",
                });
              }
            }
          },
        };
      },
    },
  },
};
