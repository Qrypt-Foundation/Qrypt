// Loaded into the pinned Nethermind test project in a temporary checkout.
// The same raw envelope goes through the validation prefix and the transaction processor.
using System;
using System.IO;
using System.Linq;
using System.Text.Json;
using Nethermind.Blockchain.Tracing;
using Nethermind.Consensus.Validators;
using Nethermind.Core;
using Nethermind.Core.Extensions;
using Nethermind.Core.Test.Builders;
using Nethermind.Core.Crypto;
using Nethermind.Blockchain;
using Nethermind.Evm.State;
using Nethermind.Evm.Tracing;
using Nethermind.Evm.TransactionProcessing;
using Nethermind.Int256;
using Nethermind.Serialization.Rlp;
using Nethermind.Specs;
using Nethermind.Specs.Forks;
using Nethermind.Specs.Test;
using NUnit.Framework;

namespace Nethermind.Evm.Test;

public partial class FrameTxProcessorTests
{
    private sealed class PaymentTracer : CallOutputTracer, IFrameTxReceiptTracer
    {
        public Address? Payer { get; private set; }
        public TxFrameReceipt[] Frames { get; private set; } = [];
        public void ReportFrameTxReceipt(Address payer, TxFrameReceipt[] frameReceipts)
            => (Payer, Frames) = (payer, frameReceipts);
    }

    private void CheckApplicationProof(Address owner, string calldata, string expected)
    {
        PaymentTracer output = new();
        Transaction probe = Build.A.Transaction.WithTo(owner).WithSenderAddress(TestItem.AddressC)
            .WithDataHex(calldata).WithValue(0).WithGasLimit(1_000_000).WithGasPrice(0).TestObject;
        TransactionResult result = _transactionProcessor.CallAndRestore(probe, output);
        Assert.That(result.TransactionExecuted, Is.True, result.ErrorDescription);
        Assert.That(output.StatusCode, Is.EqualTo(1));
        Assert.That(output.ReturnValue, Has.Length.EqualTo(32));
        Assert.That(Convert.ToHexString(output.ReturnValue![..4]), Is.EqualTo(expected));
        if (expected == "1626BA7E")
        {
            // Keep a valid signature intact while changing the ERC-1271 digest.
            byte[] differentDigest = Bytes.FromHexString(calldata);
            differentDigest[4] ^= 1;
            CheckApplicationProof(owner, differentDigest.ToHexString(true), "FFFFFFFF");
        }
    }

    private static string[] PaymentScenarios()
    {
        using JsonDocument input = JsonDocument.Parse(File.ReadAllBytes(Environment.GetEnvironmentVariable("QRYPT_CASE")!));
        return input.RootElement.TryGetProperty("predeployed", out _)
            ? ["normal", "underfunded", "valueOnly", "predeployed"]
            : ["normal", "underfunded", "valueOnly"];
    }

    [TestCaseSource(nameof(PaymentScenarios))]
    public void QryptFirstPayment(string scenario)
    {
        using JsonDocument input = JsonDocument.Parse(File.ReadAllBytes(Environment.GetEnvironmentVariable("QRYPT_CASE")!));
        JsonElement data = input.RootElement;
        ulong chain = data.GetProperty("chain").GetUInt64();
        _spec = new OverridableReleaseSpec(Prague.Instance)
        {
            IsEip8141Enabled = true, IsEip8288Enabled = true, IsEip8250Enabled = true
        };
        _specProvider = new TestSpecProvider(_spec) { ChainId = chain };
        _transactionProcessor = BuildProcessor(_stateProvider, new EthereumCodeInfoRepository(_stateProvider));
        Address owner = new(data.GetProperty("sender").GetString()!);
        Address recipient = new(data.GetProperty("recipient").GetString()!);
        foreach (JsonProperty contract in data.GetProperty("contracts").EnumerateObject())
            DeployContract(new Address(contract.Name), Bytes.FromHexString(contract.Value.GetString()!));
        JsonElement steps = data.GetProperty("steps");
        if (scenario == "predeployed")
            steps = data.GetProperty("predeployed");
        JsonElement initial = steps.EnumerateArray().First(s => s.GetProperty("expect").GetString() is "send" or "first");
        UInt256 funding = scenario switch
        {
            "underfunded" => UInt256.One,
            "valueOnly" => UInt256.Parse(initial.GetProperty("amount").ToString()),
            _ => UInt256.Parse(data.GetProperty("funding").ToString())
        };
        _stateProvider.CreateAccount(owner, funding);
        _stateProvider.Commit(Spec);
        _stateProvider.CommitTree(0);
        Assert.That(_stateProvider.GetCode(owner).Length, Is.Zero);

        if (scenario == "normal" && data.TryGetProperty("probes", out JsonElement probes))
        {
            Block preview = Build.A.Block.WithNumber(1).WithBaseFeePerGas(7).WithBeneficiary(Beneficiary).WithGasLimit(60_000_000).TestObject;
            _transactionProcessor.SetBlockExecutionContext(new BlockExecutionContext(preview.Header, Spec));
            foreach (JsonElement item in probes.EnumerateArray())
            {
                PaymentTracer output = new();
                Transaction probe = Build.A.Transaction.WithTo(new Address(item.GetProperty("to").GetString()!))
                    .WithSenderAddress(TestItem.AddressC).WithDataHex(item.GetProperty("input").GetString()!)
                    .WithValue(0).WithGasLimit(1_000_000).WithGasPrice(0).TestObject;
                var result = _transactionProcessor.CallAndRestore(probe, output);
                Assert.That(result.TransactionExecuted, Is.True, result.ErrorDescription);
                byte[] expected = Bytes.FromHexString(item.GetProperty("expected").GetString()!);
                Assert.That(output.StatusCode, Is.EqualTo(expected.Length == 36 ? 0 : 1), item.GetProperty("path").GetString());
                Assert.That(output.ReturnValue, Is.EqualTo(expected),
                    item.GetProperty("path").GetString());
            }
            TestContext.Out.WriteLine($"QRYPT {probes.GetArrayLength()} contract probes passed");
        }
        bool attempted = false;
        foreach (JsonElement step in steps.EnumerateArray())
        {
            string name = step.GetProperty("name").GetString()!;
            string expect = step.GetProperty("expect").GetString()!;
            if (scenario != "normal" && expect == "rotate") break;
            if (scenario is "underfunded" or "valueOnly" && expect is not ("first" or "send" or "setup")) continue;
            bool firstAttempt = !attempted && expect != "setup";
            attempted |= firstAttempt;
            string raw = step.GetProperty("raw").GetString()!;
            Transaction tx = Rlp.Decode<Transaction>(Bytes.FromHexString(raw), RlpBehaviors.SkipTypedWrapping)!;
            Address sender = tx.SenderAddress!;
            if (expect == "setup")
            {
                // Legacy setup or an unrelated sender publishing creation data before the payment.
                _stateProvider.CreateAccount(sender, 1.Ether);
                _stateProvider.Commit(Spec);
                _stateProvider.CommitTree(0);
            }
            else Assert.That(sender, Is.EqualTo(owner));
            UInt256 before = _stateProvider.GetBalance(owner);
            UInt256 received = _stateProvider.GetBalance(recipient);
            ulong nonce = _stateProvider.GetNonce(owner);
            int codeBytes = _stateProvider.GetCode(owner).Length;
            ulong work = FrameTxValidation.ValidationWorkGas(tx);
            ValidationResult valid = new TxValidator(chain).IsWellFormed(tx, Spec);
            if (expect == "wrongChain")
            {
                Assert.That(valid.Error, Does.Contain("chain").IgnoreCase, name);
                TestContext.Out.WriteLine($"QRYPT {name} rejected {valid.Error}");
                continue;
            }
            Assert.That(valid.Error, Is.Null, name);
            Assert.That(FrameTxValidation.HasRecognizedValidationPrefix(tx), Is.True, name);
            Assert.That(FrameTxValidation.ValidationWorkStateGas(tx), Is.LessThanOrEqualTo(500_000UL), name);
            const ulong limit = 500_000;
            if (expect == "overBudget")
            {
                Assert.That(work, Is.GreaterThan(limit));
                TestContext.Out.WriteLine($"QRYPT {name} rejected work={work} cap={limit}");
                continue;
            }
            Assert.That(work, Is.LessThanOrEqualTo(limit), name);
            if (expect == "replay")
            {
                // The prefix simulator deliberately leaves nonce checks to other stages.
                TransactionResult stale = Process(tx, baseFeePerGas: 7);
                Assert.That(stale.TransactionExecuted, Is.False, name);
                Assert.That(stale.ErrorDescription, Does.Contain("nonce").IgnoreCase);
                Assert.That(_stateProvider.GetBalance(owner), Is.EqualTo(before));
                Assert.That(_stateProvider.GetBalance(recipient), Is.EqualTo(received));
                Assert.That(_stateProvider.GetNonce(owner), Is.EqualTo(nonce));
                TestContext.Out.WriteLine($"QRYPT {name} rejected {stale.ErrorDescription}");
                continue;
            }
            Assert.That(tx.Nonce, Is.EqualTo(_stateProvider.GetNonce(sender)), name);
            var prefix = new FrameTxValidationTracer(sender, Eip8141Constants.ExpiryVerifierAddress,
                _stateProvider, Spec, maxVerifyGas: limit, maxCodeDependencies: 8);
            Block block = Build.A.Block.WithNumber(1).WithBaseFeePerGas(7).WithBeneficiary(Beneficiary)
                .WithTransactions(tx).WithGasLimit(60_000_000).TestObject;
            _transactionProcessor.SetBlockExecutionContext(new BlockExecutionContext(block.Header, Spec));
            TransactionResult result = _transactionProcessor.Process(tx, prefix, ExecutionOptions.FrameValidationPrefixOnly);
            Assert.That(_stateProvider.GetBalance(owner), Is.EqualTo(before));
            Assert.That(_stateProvider.GetBalance(recipient), Is.EqualTo(received));
            Assert.That(_stateProvider.GetNonce(owner), Is.EqualTo(nonce));
            Assert.That(_stateProvider.GetCode(owner).Length, Is.EqualTo(codeBytes));
            string? rejection = prefix.ViolationReason ?? (!result.TransactionExecuted ? result.ErrorDescription :
                prefix.Payer is null ? "no payer" : null);
            if (firstAttempt && scenario == "underfunded")
            {
                Assert.That(rejection, Is.EqualTo("validation prefix frame reverted"), name);
                Assert.That(prefix.Payer, Is.Null, name);
                TestContext.Out.WriteLine($"QRYPT {name} one wei rejected {rejection}");
                return;
            }
            if (expect == "reject")
            {
                Assert.That(rejection, Is.EqualTo("validation prefix frame reverted"), name);
                Assert.That(prefix.Payer, Is.Null, name);
                TestContext.Out.WriteLine($"QRYPT {name} rejected {rejection}");
                continue;
            }
            Assert.That(rejection, Is.Null, name);
            Assert.That(prefix.Payer, Is.EqualTo(sender), name);
            if (expect == "rotate")
            {
                // Identical management calldata must not be callable by an unrelated account.
                Assert.That(tx.Frames![^1].Target, Is.EqualTo(owner));
                PaymentTracer denied = new();
                Transaction externalCall = Build.A.Transaction.WithTo(owner).WithSenderAddress(TestItem.AddressC)
                    .WithData(tx.Frames[^1].Data.ToArray()).WithValue(0).WithGasLimit(2_000_000).WithGasPrice(0).TestObject;
                TransactionResult outside = _transactionProcessor.CallAndRestore(externalCall, denied);
                Assert.That(outside.TransactionExecuted, Is.True, outside.ErrorDescription);
                Assert.That(denied.StatusCode, Is.Zero, name);
                Assert.That(denied.Error, Does.Contain("revert").IgnoreCase, name);
                TestContext.Out.WriteLine($"QRYPT {name} external management call reverted");
            }
            PaymentTracer receipt = new();
            TransactionResult executed = Process(tx, baseFeePerGas: 7, tracer: receipt);
            Assert.That(executed.TransactionExecuted, Is.True, $"{name} {executed.ErrorDescription}");
            Assert.That(receipt.Payer, Is.EqualTo(sender));
            Assert.That(receipt.Frames.Length, Is.EqualTo(tx.Frames!.Length));
            bool failedSend = firstAttempt && scenario == "valueOnly";
            bool failedRotation = expect == "failedRotation";
            Assert.That(receipt.Frames.SkipLast(1).All(f => f.Status == TxFrameReceipt.StatusSuccess), Is.True, name);
            Assert.That(receipt.Frames[^1].Status, Is.EqualTo(failedSend || failedRotation ? TxFrameReceipt.StatusFailure : TxFrameReceipt.StatusSuccess), name);
            if (expect == "first" && data.TryGetProperty("predeployed", out _))
                for (int i = 0; i < 2; ++i)
                    Assert.That((ulong)receipt.Frames[i].GasUsed + 5_000UL, Is.LessThanOrEqualTo(tx.Frames![i].ExecutionGasLimit), name);
            int installed = _stateProvider.GetCode(owner).Length;
            Assert.That(installed, Is.Positive, name);
            if (expect != "setup")
            {
                Assert.That(expect, Is.EqualTo("first").Or.EqualTo("send").Or.EqualTo("rotate").Or.EqualTo("failedRotation"));
                Assert.That(codeBytes == 0, Is.EqualTo(expect == "first"));
                UInt256 amount = UInt256.Parse(step.GetProperty("amount").ToString());
                Assert.That(amount > 0, Is.EqualTo(expect is "first" or "send"));
                UInt256 transferred = failedSend ? UInt256.Zero : amount;
                Assert.That(_stateProvider.GetBalance(recipient), Is.EqualTo(received + transferred));
                // CREATE2 initializes the nonce to one. Payment approval also increments it.
                Assert.That(_stateProvider.GetNonce(owner), Is.EqualTo(nonce + (codeBytes == 0 ? 2UL : 1UL)));
                UInt256 fee = before - _stateProvider.GetBalance(owner) - transferred;
                Assert.That(fee, Is.EqualTo((UInt256)receipt.GasSpent * (tx.MaxPriorityFeePerGas + 7)));
                if (!failedSend && step.TryGetProperty("gas", out JsonElement gas))
                    Assert.That(receipt.GasSpent, Is.EqualTo(gas.GetUInt64()));
                if (!failedSend && step.TryGetProperty("frameGas", out JsonElement frameGas))
                    Assert.That(receipt.Frames.Select(f => f.GasUsed), Is.EqualTo(frameGas.EnumerateArray().Select(f => f.GetUInt64())));
                if (data.TryGetProperty("runtimeHash", out JsonElement runtime))
                    Assert.That(Keccak.Compute(_stateProvider.GetCode(owner).Span).ToString(), Is.EqualTo(runtime.GetString()));
                if (scenario == "normal" && expect is "first" or "rotate" or "failedRotation" && data.TryGetProperty("oldProof", out JsonElement oldProof))
                {
                    CheckApplicationProof(owner, oldProof.GetString()!, expect == "rotate" ? "FFFFFFFF" : "1626BA7E");
                    CheckApplicationProof(owner, data.GetProperty("newProof").GetString()!, expect == "rotate" ? "1626BA7E" : "FFFFFFFF");
                    TestContext.Out.WriteLine($"QRYPT {name} ERC-1271 old and new key checks passed");
                }
                if (failedRotation)
                    TestContext.Out.WriteLine($"QRYPT {name} management failed, old key retained, paid={fee} nonce={_stateProvider.GetNonce(owner)}");
                if (failedSend)
                {
                    TestContext.Out.WriteLine($"QRYPT {name} payment failed, paid={fee} nonce={_stateProvider.GetNonce(owner)} code={installed}");
                    // Simulate another public funding transfer. Next send must omit deployment.
                    _stateProvider.AddToBalance(owner, 1.Ether, Spec);
                    _stateProvider.Commit(Spec);
                    _stateProvider.CommitTree(0);
                }
            }
            TestContext.Out.WriteLine($"QRYPT {scenario} {name} bytes={(raw.Length - 2)/2} work={work} frames={string.Join(",", receipt.Frames.Select(f => f.GasUsed))} gas={receipt.GasSpent} code={installed}");
        }
    }
}
