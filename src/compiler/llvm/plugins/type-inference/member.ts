import { applyAliasArguments } from '../../../semantic/plugins/type-inference/_alias-arguments.js';
import { boxedTypeOf } from '../builtin-values.js';
import { chainHasOptional } from '../parser/optional-chain.js';
import type { ExpressionLite } from '../../../../parser/expressions/expression.js';
import { ExpressionType } from '../../../../parser/expressions/expression-type.js';
import type { MemberExpression } from '../../../../parser/expressions/member-expression.js';
import type { TypeInferenceContext } from '../../../semantic/plugins/type-inference.js';
import type { LLVMTypeInferenceAnalyzer } from '../type-inference.js';
import type { LLVMIRStructType, LLVMIRType } from '../../../../llvm-adapter/llvm-ir-ast.js';
import { i8Type } from '../../../../llvm-adapter/llvm-ir-ast.js';
import type { Statement } from '../../../../parser/statements/index.js';
import { extendWalker } from '../../../../pipeline/types.js';
import type { Located, LocatedASTNode } from '../../../../shared/extensions.js';
import { augmentResults } from '../../../../pipeline/runner.js';
import type { LLVMTypeInferenceContext } from '../../emit-plugin.js';
import type { ConstantExpression } from '../../../../parser/expressions/constant-expression.js';
import type { Type } from '../../../semantic/plugins/type-inference/_types.js';
import { isTypeParamName } from '../../../semantic/plugins/type-inference/_inheritance.js';
import { getActiveSemanticVariableType, getInferredLLVMType, getSemanticType, lookupProperty, lowerSemanticType } from './inferred-type.js';

/**
 * The type of `name` in `type`, looking through references this phase cannot resolve by scope (a name imported with `import type`
 * only is never bound here): the modules already loaded export it. Objects, classes, aliases, intersections and unions of those.
 */
function findMemberAcrossModules(context: LLVMTypeInferenceContext, type: Type<LLVMIRType> | undefined, name: string, depth = 0, explicitOnly = false): Type<LLVMIRType> | undefined
{
    if (!type || depth > 8)
        return undefined;
    switch (type.kind)
    {
        case 'object':
            return type.properties.get(name)?.type ?? (explicitOnly ? undefined : type.indexSignature?.valueType);
        case 'class':
            return type.instanceType.kind === 'object' ? type.instanceType.properties.get(name)?.type : undefined;
        case 'generic':
            return findMemberAcrossModules(context, type.base, name, depth + 1, explicitOnly);
        case 'typeRef':
        {
            let resolved: Type<LLVMIRType> | undefined = type.base;
            if (!resolved && type.name)
            {
                if (type.modulePath)
                    resolved = context.modules.get(type.modulePath)?.output?.exports[type.name];
                if (!resolved && !isTypeParamName(type.name))
                    for (const module of context.modules.values())
                    {
                        resolved = module.output?.exports[type.name];
                        if (resolved)
                            break;
                    }
            }
            if (resolved && !type.typeArgs?.length)
                resolved = applyAliasArguments(type.name, resolved, undefined);
            return resolved && resolved !== type ? findMemberAcrossModules(context, resolved, name, depth + 1, explicitOnly) : undefined;
        }
        case 'intersection':
        case 'union':
        {
            for (const part of type.members)
            {
                const found = findMemberAcrossModules(context, part, name, depth + 1, explicitOnly || type.kind === 'intersection');
                if (found)
                    return found;
            }
            if (type.kind === 'intersection' && !explicitOnly)
                for (const part of type.members)
                {
                    const found = findMemberAcrossModules(context, part, name, depth + 1);
                    if (found)
                        return found;
                }
            return undefined;
        }
        default:
            return undefined;
    }
}

export class LLVMTypeInferenceMemberExpressionWalkerPlugin

    extends extendWalker<'llvmInferType', LLVMTypeInferenceContext, LocatedASTNode, Located & MemberExpression<any, any, any>, LocatedASTNode, LocatedASTNode, Located & ExpressionLite, LLVMTypeInferenceAnalyzer>('llvmInferType',
        function (expression: ExpressionLite | Statement): expression is Located & MemberExpression<any, any, any>
        {
            return 'type' in expression && expression.type === ExpressionType.MemberExpression;
        },
        function (
            expression: MemberExpression<any, any, any>,
            context: LLVMTypeInferenceContext,
            walker: LLVMTypeInferenceAnalyzer
        )
        {
            // a method of a built-in taken as a value: the built-in's own value is read, not the name
            const boxed = (expression as { builtinMember?: string }).builtinMember ? boxedTypeOf(context, expression) : undefined;
            if (boxed)
            {
                context.setType(expression, { kind: 'native', native: boxed });
                return context;
            }
            if (expression.source)
                augmentResults(context, walker.llvmInferType(expression.source as ExpressionLite as LocatedASTNode, context, walker));
            augmentResults(context, walker.llvmInferType(expression.member as ExpressionLite as LocatedASTNode, context, walker));

            const sourceNameValue = (expression.source as { name?: unknown }).name;
            let sourceType = getSemanticType(context, expression.source);
            if (typeof sourceNameValue === 'string')
                sourceType = getActiveSemanticVariableType(context, sourceNameValue) ?? sourceType;

            let semanticMemberType: Type<LLVMIRType> | undefined;
            const semanticTypeArgs = sourceType?.kind === 'typeRef' ? sourceType.typeArgs : undefined;
            // (a generic alias applied to its arguments, `InfixOperator<N, E>`, stands for what it expands to: its members are found there)
            while ((sourceType?.kind === 'typeRef' || sourceType?.kind === 'generic') && sourceType.base)
                sourceType = sourceType.base;

            // `a as A & { x?: T }`: the member is looked up in each part
            if (sourceType?.kind === 'intersection' && expression.member.type === ExpressionType.ConstantExpression)
            {
                const wanted = (expression.member as ConstantExpression<string | number>).value;
                for (const part of sourceType.members)
                {
                    let resolvedPart: Type<LLVMIRType> | undefined = part;
                    while (resolvedPart?.kind === 'typeRef' && resolvedPart.base)
                        resolvedPart = resolvedPart.base;
                    const found = resolvedPart?.kind === 'object' ? resolvedPart.properties.get(wanted)?.type
                        : resolvedPart?.kind === 'class' && resolvedPart.instanceType.kind === 'object' ? resolvedPart.instanceType.properties.get(wanted)?.type
                            : undefined;
                    if (found)
                    {
                        semanticMemberType = found;
                        break;
                    }
                }
            }
            if (expression.member.type === ExpressionType.ConstantExpression)
            {
                const memberName = (expression.member as ConstantExpression<string | number>).value;
                // (an index is looked up as its text: natively a string-keyed map cannot be asked for a number)
                const propertyName = String(memberName);
                if (sourceType?.kind === 'class' && sourceType.instanceType.kind === 'object')
                    semanticMemberType = sourceType.instanceType.properties.get(propertyName)?.type;
                else if (sourceType?.kind === 'object')
                    // a constant key that is not a declared property reads through the index signature (`t["a"]` on `{ [key: string]: unknown }`)
                    semanticMemberType = sourceType.properties.get(propertyName)?.type ?? sourceType.indexSignature?.valueType;
                else if (sourceType?.kind === 'native')
                    // (a raw pointer has no fields: `p[0]` is typed like `p[i]`, below)
                    semanticMemberType = (sourceType.native as Partial<LLVMIRStructType>).fields?.get(String(memberName))
                        ? { kind: 'native', native: (sourceType.native as LLVMIRStructType).fields.get(String(memberName))! }
                        : undefined;
            }
            else if (sourceType?.kind === 'class' && sourceType.instanceType.kind === 'object')
            {
                semanticMemberType = sourceType.instanceType.indexSignature?.valueType
                    ?? semanticTypeArgs?.[0]
                    ?? (sourceType.superClass?.kind === 'typeRef'
                        && sourceType.superClass.base?.kind === 'class'
                        && sourceType.superClass.base.instanceType.kind === 'object'
                        ? sourceType.superClass.base.instanceType.indexSignature?.valueType
                        : undefined);
            }
            else if (sourceType?.kind === 'object')
            {
                semanticMemberType = sourceType.indexSignature?.valueType;
            }

            // a named type this phase cannot resolve (`import type` only): look it up in the loaded modules
            let foundAcrossModules = false;
            if (!semanticMemberType && expression.member.type === ExpressionType.ConstantExpression
                && typeof (expression.member as ConstantExpression<string | number>).value === 'string')
            {
                const original = getSemanticType(context, expression.source);
                if (original && (original.kind === 'typeRef' || original.kind === 'generic' || original.kind === 'union' || original.kind === 'intersection'))
                {
                    const found = findMemberAcrossModules(context, original, (expression.member as ConstantExpression<string>).value);
                    // (only plain data members are typed here: strings, numbers, booleans; methods are called through their own signature)
                    const isPlainData = (candidate: Type<LLVMIRType>): boolean => candidate.kind === 'primitive' && ['string', 'number', 'boolean', 'undefined', 'null'].includes(candidate.name) || candidate.kind === 'literal'
                        || candidate.kind === 'union' && candidate.members.every(isPlainData);
                    if (found && isPlainData(found))
                    {
                        semanticMemberType = found;
                        foundAcrossModules = true;
                    }
                }
            }
            // `a?.b` that may be `undefined` is held as such, whatever the field itself is
            if (chainHasOptional(expression))
            {
                const read = getSemanticType(context, expression);
                if (read?.kind === 'union' && read.members.some(member => member.kind === 'primitive' && member.name === 'undefined'))
                    semanticMemberType = read;
            }
            const llvmSourceType = getInferredLLVMType(context, expression.source);
            if (!semanticMemberType)
            {
                const memberName = expression.member.type === ExpressionType.ConstantExpression
                    ? (expression.member as ConstantExpression<string | number>).value
                    : undefined;
                const isIndexAccess = typeof memberName === 'number' || memberName === undefined;
                if (llvmSourceType?.kind === 'native')
                {
                    if (llvmSourceType.native.kind === 'ptr' && llvmSourceType.native.to.kind === 'struct')
                    {
                        // (through a `string` local: natively `replace` is not among the methods found on an `any`)
                        const structName: string = llvmSourceType.native.to.name;
                        const sourceClassName = structName.replace(/^class\./, '');
                        for (let i = context.scopeStack.length - 1; i >= 0 && !semanticMemberType; i--)
                        {
                            const classInfo = context.scopeStack[i]!.types.get(sourceClassName);
                            if (classInfo?.type.kind === 'object')
                            {
                                let declared: Type<LLVMIRType> | undefined = undefined;
                                if (typeof memberName === 'string')
                                    declared = lookupProperty(classInfo.type, memberName);
                                if (!declared && isIndexAccess)
                                    declared = classInfo.type.indexSignature?.valueType;
                                semanticMemberType = declared;
                            }
                        }

                    }
                    if (!semanticMemberType && isIndexAccess && llvmSourceType.native.kind === 'array')
                    {
                        semanticMemberType = { kind: 'native', native: llvmSourceType.native.elementType };
                    }
                    else if (!semanticMemberType
                        && isIndexAccess
                        && llvmSourceType.native.kind === 'ptr'
                        && llvmSourceType.native.to.kind === 'array')
                    {
                        semanticMemberType = { kind: 'native', native: llvmSourceType.native.to.elementType };
                    }
                    else if (!semanticMemberType
                        && isIndexAccess
                        && llvmSourceType.native.kind === 'ptr'
                        && llvmSourceType.native.to.kind !== 'struct')
                    {
                        semanticMemberType = { kind: 'native', native: llvmSourceType.native.to };
                    }
                    else if (!semanticMemberType && isIndexAccess)
                    {
                        semanticMemberType = llvmSourceType;
                    }
                }
            }

            const memberName = expression.member.type === ExpressionType.ConstantExpression
                ? (expression.member as ConstantExpression<string | number>).value
                : undefined;
            const isIndexAccess = typeof memberName !== 'string';
            const isOpaquePointerIndex = isIndexAccess
                && llvmSourceType?.kind === 'native'
                && llvmSourceType.native.kind === 'ptr'
                && llvmSourceType.native.to.kind === 'opaque';
            const inferredType = isOpaquePointerIndex
                ? { kind: 'native' as const, native: i8Type }
                : foundAcrossModules && semanticMemberType ? lowerSemanticType(semanticMemberType, context) ?? getInferredLLVMType(context, expression)
                : getInferredLLVMType(context, expression)
                ?? (semanticMemberType ? lowerSemanticType(semanticMemberType, context) : undefined);
            if (!inferredType)
                return context.reportRecoverableError('Could not infer type for member expression', expression.loc);
            context.setType(expression, inferredType);
            return context;
        })
{

}
